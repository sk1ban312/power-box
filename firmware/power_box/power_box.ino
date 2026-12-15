/*
  Power Box firmware - Auto-Optimizing Monitor Arm, power subsystem
  Board: ESP32 Dev Module, Partition Scheme "Huge APP (3MB No OTA/1MB SPIFFS)".
  Library: PubSubClient (Nick O'Leary).

  Streams telemetry twice a second to MQTT (live dashboard) and to the Jetson over UART2 (J11),
  and takes commands from both. app_link.cpp also serves the Power Monitor App over Bluetooth
  and its own Wi-Fi "PowerMonitor", with the same interface as the first prototype.

  DEMO 1  PCB not soldered yet: currents are simulated. The Wi-Fi link, MQTT, commands,
          overcurrent trip logic and E-STOP logic are real. The DevKit BOOT button acts as E-STOP.
  DEMO 0  Reads both INA226 sensors, the E-STOP input and the NTC on the Power Box PCB.
*/
#include <WiFi.h>
#include <Wire.h>
#include <PubSubClient.h>
#include "app_link.h"

#define DEMO 1

// ---------- Wi-Fi (2.4 GHz only; iPhone hotspot: turn on "Maximize Compatibility") ----------
const char* WIFI_SSID = "YOUR_HOTSPOT_NAME";
const char* WIFI_PASS = "YOUR_HOTSPOT_PASSWORD";

// ---------- MQTT (must match the dashboard) ----------
const char* MQTT_HOST = "broker.hivemq.com";
const uint16_t MQTT_PORT = 1883;
#define BASE "eama/pb7q3x"
const char* T_STATE  = BASE "/state";
const char* T_ONLINE = BASE "/online";
const char* T_CMD    = BASE "/cmd";

// ---------- Pins (Power Box PCB) ----------
const int PIN_SDA = 21, PIN_SCL = 22;
const int PIN_MOT_EN  = 25;   // Q3 -> Q2 motor switch, HIGH = motors on
const int PIN_ESTOP   = 34;   // HIGH = E-STOP contacts open = stop
const int PIN_NTC     = 35;   // R15 10k to 3.3 V, NTC to GND
const int PIN_LED_PWR = 4, PIN_LED_JET = 32, PIN_LED_MOT = 18;
const int PIN_BOOT    = 0;    // DevKit BOOT button (E-STOP in demo)
const int PIN_LED_DEV = 2;    // DevKit on-board LED, if fitted
const int UART_RX = 16, UART_TX = 17;

// ---------- Limits ----------
const float MOT_LIMIT_A = 8.0f;   // motor line trips after 2 samples above this (40 ms)

// ---------- INA226 (DEMO 0) ----------
const uint8_t INA_JET = 0x40, INA_MOT = 0x41;          // confirm with the I2C scan after soldering
const float R_JET = 0.020f, R_MOT = 0.002f;            // R2, R3
const float LSB_JET = 0.000125f, LSB_MOT = 0.001f;     // A/bit -> CAL 2048 and 2560

WiFiClient net;
PubSubClient mqtt(net);

float busV = 0, jetA = 0, motA = 0, logicA = 0.22f, wh = 0, tempC = 0;
bool motorsOn = true, tripped = false, estop = false, bootLatch = false;
int overCount = 0;
char lastAck[16] = "";
uint32_t stallUntil = 0;

// ---------- INA226 ----------
void inaWrite(uint8_t a, uint8_t reg, uint16_t v) {
  Wire.beginTransmission(a); Wire.write(reg); Wire.write(v >> 8); Wire.write(v & 0xFF); Wire.endTransmission();
}
int16_t inaRead(uint8_t a, uint8_t reg) {
  Wire.beginTransmission(a); Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(a, (uint8_t)2) != 2) return 0;
  uint8_t hi = Wire.read(), lo = Wire.read();
  return (int16_t)((hi << 8) | lo);
}
void inaInit(uint8_t a, float lsb, float r) {
  inaWrite(a, 0x00, 0x4327);                                  // 4 averages, 1.1 ms, continuous
  inaWrite(a, 0x05, (uint16_t)(0.00512f / (lsb * r) + 0.5f)); // calibration register
}

// ---------- commands (MQTT and UART use the same JSON) ----------
void handleCmd(const char* s) {
  const char* id = strstr(s, "\"id\":\"");
  if (id) { id += 6; int k = 0; while (id[k] && id[k] != '"' && k < 15) { lastAck[k] = id[k]; k++; } lastAck[k] = 0; }
  if (strstr(s, "\"c\":\"mot\"")) {
    bool on = strstr(s, "\"v\":1") != nullptr;
    if (on && estop) return;                 // E-STOP wins
    motorsOn = on; if (on) tripped = false;
  } else if (strstr(s, "\"c\":\"stall\"")) {
    stallUntil = millis() + 300;             // simulated stall of all 4 servos
  }
}
void onMqtt(char*, byte* p, unsigned int n) {
  char b[160]; n = min(n, (unsigned int)sizeof(b) - 1); memcpy(b, p, n); b[n] = 0; handleCmd(b);
}

// ---------- measurements ----------
float noise(float amp) { return amp * (random(-1000, 1001) / 1000.0f); }

void sample(float dt) {
#if DEMO
  float t = millis() / 1000.0f;
  float ph = fmodf(t, 7.0f), move = ph < 2.5f ? sinf(ph / 2.5f * PI) : 0;
  bool live = motorsOn && !tripped && !estop;
  jetA   = 2.55f + 0.25f * sinf(t * 0.7f) + noise(0.05f);
  motA   = live ? (millis() < stallUntil ? 10.8f : 0.40f + 4.1f * move + noise(0.06f)) : 0;
  logicA = 0.22f + noise(0.01f);
  busV   = 12.10f - 0.012f * (jetA + motA + logicA) + noise(0.005f);
  tempC  = 30.0f + 0.4f * (jetA + motA) + noise(0.1f);
#else
  busV  = inaRead(INA_JET, 0x02) * 0.00125f;
  jetA  = inaRead(INA_JET, 0x04) * LSB_JET;
  motA  = inaRead(INA_MOT, 0x04) * LSB_MOT;
  float mv = analogReadMilliVolts(PIN_NTC) / 1000.0f;
  if (mv > 0.05f && mv < 3.25f) {
    float rt = 10000.0f * mv / (3.3f - mv);
    tempC = 1.0f / (1.0f / 298.15f + logf(rt / 10000.0f) / 3977.0f) - 273.15f;
  }
#endif
  // overcurrent trip: 2 samples in a row above the limit
  if (motorsOn && motA > MOT_LIMIT_A) { if (++overCount >= 2) { motorsOn = false; tripped = true; overCount = 0; } }
  else overCount = 0;
  wh += busV * (jetA + motA + logicA) * dt / 3600.0f;
}

void readEstop() {
#if DEMO
  static bool last = HIGH; static uint32_t tEdge = 0;
  bool b = digitalRead(PIN_BOOT);
  if (b != last && millis() - tEdge > 40) { tEdge = millis(); last = b; if (b == LOW) bootLatch = !bootLatch; }
  bool now = bootLatch;
#else
  bool now = digitalRead(PIN_ESTOP) == HIGH;
#endif
  if (now && !estop) motorsOn = false;        // releasing E-STOP must not restart the motors
  estop = now;
}

void outputs() {
  bool live = motorsOn && !tripped && !estop;
  bool blink = (millis() / 125) % 2;
  digitalWrite(PIN_MOT_EN, live);
  digitalWrite(PIN_LED_PWR, HIGH);
  digitalWrite(PIN_LED_JET, jetA > 0.05f);
  bool mot = (tripped || estop) ? blink : live;
  digitalWrite(PIN_LED_MOT, mot);
  digitalWrite(PIN_LED_DEV, mot);
}

// ---------- network ----------
void mqttTick() {
  static uint32_t lastTry = 0;
  if (mqtt.connected()) { mqtt.loop(); return; }
  if (WiFi.status() != WL_CONNECTED || millis() - lastTry < 3000) return;
  lastTry = millis();
  char id[24]; snprintf(id, sizeof id, "pb-%08lx", (unsigned long)(ESP.getEfuseMac() & 0xFFFFFFFF));
  if (mqtt.connect(id, T_ONLINE, 1, true, "0")) {
    mqtt.publish(T_ONLINE, "1", true);
    mqtt.subscribe(T_CMD);
    Serial.println("MQTT connected");
  }
}

void uartTick() {
  static char line[160]; static int n = 0;
  while (Serial2.available()) {
    char c = Serial2.read();
    if (c == '\n') { line[n] = 0; if (n) handleCmd(line); n = 0; }
    else if (n < (int)sizeof(line) - 1) line[n++] = c;
  }
}

void publish() {
  char b[300];
  snprintf(b, sizeof b,
    "{\"up\":%lu,\"v\":%.2f,\"j\":%.3f,\"m\":%.3f,\"l\":%.3f,\"wh\":%.4f,\"T\":%.1f,"
    "\"mo\":%d,\"tr\":%d,\"es\":%d,\"rs\":%d,\"hp\":%u,\"ack\":\"%s\",\"demo\":%d}",
    millis() / 1000, busV, jetA, motA, logicA, wh, tempC,
    motorsOn && !tripped && !estop, tripped, estop, (int)WiFi.RSSI(), (unsigned)(ESP.getFreeHeap() / 1024), lastAck, DEMO);
  if (mqtt.connected()) mqtt.publish(T_STATE, b);
  Serial2.println(b);
}

void setup() {
  Serial.begin(115200);
  Serial2.begin(115200, SERIAL_8N1, UART_RX, UART_TX);
  pinMode(PIN_MOT_EN, OUTPUT); pinMode(PIN_LED_PWR, OUTPUT); pinMode(PIN_LED_JET, OUTPUT);
  pinMode(PIN_LED_MOT, OUTPUT); pinMode(PIN_LED_DEV, OUTPUT);
  pinMode(PIN_BOOT, INPUT_PULLUP); pinMode(PIN_ESTOP, INPUT);
  Wire.begin(PIN_SDA, PIN_SCL);
#if !DEMO
  inaInit(INA_JET, LSB_JET, R_JET); inaInit(INA_MOT, LSB_MOT, R_MOT);
#endif
  randomSeed(esp_random());
  WiFi.mode(WIFI_AP_STA); WiFi.setAutoReconnect(true);   // Bluetooth needs the default Wi-Fi modem sleep
  appLinkSetup(DEMO);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMqtt);
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(15);
  Serial.println(DEMO ? "Power Box: DEMO data" : "Power Box: INA226 sensors");
}

void loop() {
  static uint32_t tS = 0, tP = 0, tL = 0;
  uint32_t now = millis();
  readEstop();
  if (now - tS >= 20) { sample(min((now - tS) / 1000.0f, 0.1f)); tS = now; }
  outputs();
  mqttTick();
  uartTick();
  if (now - tP >= 500) { publish(); tP = now; }
  appLinkTick();
  if (now - tL >= 5000) {
    tL = now;
    Serial.printf("WiFi %s %d dBm | MQTT %s | motors %d | trip %d | estop %d | %.2f V\n",
      WiFi.status() == WL_CONNECTED ? "ok" : "--", (int)WiFi.RSSI(), mqtt.connected() ? "ok" : "--",
      motorsOn, tripped, estop, busV);
  }
}
