/*
  Power Monitor App link

  The Power Monitor App (iPhone and Windows) was written for the first prototype. This file gives
  the Power Box the same interface, so both apps work with it unchanged:
    - Bluetooth "PowerMonitor"                    iPhone app
    - Wi-Fi "PowerMonitor" (password capstone123)  Windows app, http://192.168.4.1
  The ESP32 stays on the hotspot at the same time, so the live dashboard keeps working.
  Wi-Fi and Bluetooth together need Tools -> Partition Scheme -> "Huge APP (3MB No OTA/1MB SPIFFS)".

  The app shows three lines. On the Power Box they are:
    servo   motor line   switched by the ESP32, trips above 8 A
    jetson  Jetson line  always on, fuse F1 (5 A)
    v5      5 V logic    ESP32 and LEDs through U4 (R-78K5.0-1.0, 1 A)

  Bluetooth telemetry (read + notify, every 500 ms and right after a change): 81 bytes, little-endian
    0  u8   version = 1
    1  u8   flags: b0 total trip, b1 E-STOP, b2..b4 sensors found (total, Jetson, 5 V)
    2  u32  uptime, s
    6  f32  bus V      10 f32 total A      14 f32 total Wh
    18 f32  total limit A   22 f32 motor line V   26 f32 idle A (0: each line is measured directly)
    30 3 x 17 bytes, order servo, jetson, v5:
         u8 flags (b0 on, b1 trip), f32 A, f32 V, f32 Wh, f32 limit A
  Commands (Bluetooth write as text, or HTTP): "set servo 0|1" (/set?line=servo&on=1), "whreset",
    "hist" (/history). "limit", "zero" and switching the Jetson or 5 V line are answered with the
    reason they do not apply to the Power Box. Reply (Bluetooth notify / HTTP body): "ok" or that text.
  History: the last hour in RAM, one slot per 5 s with the average and peak power of total, motors,
    Jetson and 5 V, plus the last 32 events. Lost on reset. Blob, little-endian:
    header 16 bytes: u8 version=1, u8 channels=4, u16 slot s, u16 slot count, u16 event count,
                     u32 uptime now (s), u32 uptime at the end of the newest slot (s)
    slots, oldest first, 32 bytes: 4 x (f32 avg W, f32 peak W)
    events, oldest first, 12 bytes: u32 uptime (s), u8 type, u8 line (255 none), u16 0, f32 value
    Event types: 1 line on, 2 line off, 3 line overload, 4 total overload, 5 E-STOP pressed,
                 6 E-STOP released, 7 boot
    Over Bluetooth it streams in chunks of u16 offset + up to 180 bytes, one chunk every 15 ms.
*/
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLE2902.h>
#include "app_link.h"

// ---------- shared with power_box.ino ----------
extern float busV, jetA, motA, logicA, wh;
extern bool motorsOn, tripped, estop;
void handleCmd(const char* s);

namespace {

// ---------- settings ----------
const char* AP_SSID  = "PowerMonitor";
const char* AP_PASS  = "capstone123";
const char* BLE_NAME = "PowerMonitor";
const char* UUID_SERVICE = "7e4a0001-5c3b-4d2e-9f61-2b8c0d1e3f40";
const char* UUID_TELEM   = "7e4a0002-5c3b-4d2e-9f61-2b8c0d1e3f40";
const char* UUID_COMMAND = "7e4a0003-5c3b-4d2e-9f61-2b8c0d1e3f40";
const char* UUID_REPLY   = "7e4a0004-5c3b-4d2e-9f61-2b8c0d1e3f40";
const char* UUID_HISTORY = "7e4a0005-5c3b-4d2e-9f61-2b8c0d1e3f40";
const size_t TELEM_LEN = 81;

enum { L_SERVO, L_JETSON, L_5V };
const char* KEYS[3]       = {"servo", "jetson", "v5"};
const float LIMIT_A[3]    = {8.0f, 5.0f, 1.0f};   // motor trip, fuse F1, U4 rating
const float TOTAL_LIMIT_A = 20.0f;                // fuse F0

const char* NOT_SWITCHED = "The Jetson and 5 V lines are always on in the Power Box";
const char* FIXED_LIMITS = "Fixed in the Power Box: motors 8 A (ESP32 trip), Jetson 5 A (fuse F1), input 20 A (fuse F0)";
const char* NO_ZERO      = "Not needed: the Power Box measures each line directly";

bool   demoData = true;
float  lineA[3], lineV[3];
double lineWh[3];
bool   pushNow = false;   // send Bluetooth telemetry right away so every client sees the change
uint32_t lastSampleMs = 0;
bool   prevLive = false, prevTrip = false, prevEstop = false;
WebServer server(80);

bool motorLive() { return motorsOn && !tripped && !estop; }
bool lineOn(int i) { return i == L_SERVO ? motorLive() : true; }
float totalA() { return jetA + motA + logicA; }
uint32_t uptimeS() { return millis() / 1000; }

// the app's three lines, from the Power Box readings
void readLines() {
  lineA[L_SERVO]  = motA;
  lineV[L_SERVO]  = motorLive() ? busV : 0;
  lineA[L_JETSON] = jetA;
  lineV[L_JETSON] = busV;
  lineV[L_5V]     = 5.0f;
  lineA[L_5V]     = logicA * busV / 5.0f;   // logic power seen on the 5 V side
}

// ---------- history ----------
const uint16_t HIST_SLOT_S      = 5;
const uint16_t HIST_SLOTS       = 720;
const uint8_t  HIST_EVENTS      = 32;
const size_t   HIST_HEADER      = 16;
const size_t   HIST_SLOT_BYTES  = 32;
const size_t   HIST_EVENT_BYTES = 12;

enum { EV_ON = 1, EV_OFF, EV_TRIP, EV_TOTAL_TRIP, EV_ESTOP, EV_ESTOP_RELEASED, EV_BOOT };

struct HistSlot  { float ch[4][2]; };   // [channel][0 = avg W, 1 = peak W], same layout as the blob
struct HistEvent { uint32_t t; uint8_t type; uint8_t line; float value; };

HistSlot  histSlots[HIST_SLOTS];
uint16_t  histHead = 0, histCount = 0;   // head = next slot to write
uint32_t  histNewestEnd = 0;
HistEvent histEvents[HIST_EVENTS];
uint8_t   histEvHead = 0, histEvCount = 0;

double   accSum[4] = {0, 0, 0, 0};
float    accPeak[4] = {0, 0, 0, 0};
uint32_t accN = 0, slotStartMs = 0;

// A Bluetooth transfer takes ~2 s. While it runs the ring is frozen so the blob does not
// shift under it; new slots and events wait here.
bool      histFrozen = false;
HistSlot  waitSlots[2];
uint32_t  waitSlotEnd[2];
uint8_t   waitSlotN = 0;
HistEvent waitEvents[8];
uint8_t   waitEventN = 0;

void storeSlot(const HistSlot &s, uint32_t end) {
  histSlots[histHead] = s;
  histHead = (histHead + 1) % HIST_SLOTS;
  if (histCount < HIST_SLOTS) histCount++;
  histNewestEnd = end;
}

void storeEvent(const HistEvent &e) {
  histEvents[histEvHead] = e;
  histEvHead = (histEvHead + 1) % HIST_EVENTS;
  if (histEvCount < HIST_EVENTS) histEvCount++;
}

void logEvent(uint8_t type, int line, float value) {
  HistEvent e = { uptimeS(), type, (uint8_t)(line < 0 ? 255 : line), value };
  if (!histFrozen) storeEvent(e);
  else if (waitEventN < 8) waitEvents[waitEventN++] = e;
}

// called every 20 ms with the power of total, motors, Jetson, 5 V
void histAccumulate(const float p[4]) {
  for (int i = 0; i < 4; i++) {
    accSum[i] += p[i];
    if (accN == 0 || p[i] > accPeak[i]) accPeak[i] = p[i];
  }
  accN++;
  uint32_t now = millis();
  if (now - slotStartMs < HIST_SLOT_S * 1000UL) return;

  HistSlot s;
  for (int i = 0; i < 4; i++) {
    s.ch[i][0] = accSum[i] / accN;
    s.ch[i][1] = accPeak[i];
    accSum[i] = 0;
  }
  accN = 0;
  slotStartMs = now;
  if (!histFrozen) storeSlot(s, now / 1000);
  else if (waitSlotN < 2) { waitSlots[waitSlotN] = s; waitSlotEnd[waitSlotN] = now / 1000; waitSlotN++; }
}

void histUnfreeze() {
  histFrozen = false;
  for (int i = 0; i < waitSlotN; i++) storeSlot(waitSlots[i], waitSlotEnd[i]);
  for (int i = 0; i < waitEventN; i++) storeEvent(waitEvents[i]);
  waitSlotN = 0;
  waitEventN = 0;
}

size_t histBlobSize() {
  return HIST_HEADER + histCount * HIST_SLOT_BYTES + histEvCount * HIST_EVENT_BYTES;
}

// Copies up to n bytes of the blob starting at byte off; returns how many were copied.
size_t histRead(size_t off, uint8_t *out, size_t n) {
  const size_t slotsEnd = HIST_HEADER + histCount * HIST_SLOT_BYTES;
  const size_t total = histBlobSize();
  size_t done = 0;
  while (done < n && off < total) {
    uint8_t part[HIST_SLOT_BYTES];
    size_t base, len;
    if (off < HIST_HEADER) {
      uint16_t slotS = HIST_SLOT_S, cnt = histCount, evc = histEvCount;
      uint32_t up = uptimeS();
      part[0] = 1;
      part[1] = 4;
      memcpy(part + 2,  &slotS, 2);
      memcpy(part + 4,  &cnt, 2);
      memcpy(part + 6,  &evc, 2);
      memcpy(part + 8,  &up, 4);
      memcpy(part + 12, &histNewestEnd, 4);
      base = 0;
      len = HIST_HEADER;
    } else if (off < slotsEnd) {
      size_t k = (off - HIST_HEADER) / HIST_SLOT_BYTES;
      uint16_t idx = (histHead + HIST_SLOTS - histCount + k) % HIST_SLOTS;
      memcpy(part, &histSlots[idx], HIST_SLOT_BYTES);
      base = HIST_HEADER + k * HIST_SLOT_BYTES;
      len = HIST_SLOT_BYTES;
    } else {
      size_t k = (off - slotsEnd) / HIST_EVENT_BYTES;
      const HistEvent &e = histEvents[(histEvHead + HIST_EVENTS - histEvCount + k) % HIST_EVENTS];
      memcpy(part, &e.t, 4);
      part[4] = e.type;
      part[5] = e.line;
      part[6] = 0;
      part[7] = 0;
      memcpy(part + 8, &e.value, 4);
      base = slotsEnd + k * HIST_EVENT_BYTES;
      len = HIST_EVENT_BYTES;
    }
    size_t from = off - base;
    size_t take = min(len - from, n - done);
    memcpy(out + done, part + from, take);
    done += take;
    off += take;
  }
  return done;
}

// every 20 ms: energy per line and the history slot
void sampleLines() {
  uint32_t now = millis();
  float dt = min((now - lastSampleMs) / 1000.0f, 0.1f);
  lastSampleMs = now;
  readLines();
  float p[4] = { busV * totalA(), 0, 0, 0 };
  for (int i = 0; i < 3; i++) {
    p[i + 1] = lineV[i] * lineA[i];
    lineWh[i] += p[i + 1] * dt / 3600.0;
  }
  histAccumulate(p);
}

// motor line changes, whoever caused them (app, dashboard, Jetson, E-STOP or the trip)
void watchEvents() {
  bool live = motorLive();
  if (estop != prevEstop)       logEvent(estop ? EV_ESTOP : EV_ESTOP_RELEASED, -1, lineV[L_SERVO]);
  else if (tripped && !prevTrip) logEvent(EV_TRIP, L_SERVO, motA);
  else if (live != prevLive)     logEvent(live ? EV_ON : EV_OFF, L_SERVO, 0);
  if (live != prevLive || tripped != prevTrip || estop != prevEstop) pushNow = true;
  prevLive = live;
  prevTrip = tripped;
  prevEstop = estop;
}

// ---------- commands (Bluetooth and HTTP, return "ok" or the reason) ----------
String cmdSet(const String &k, bool on) {
  if (k == "jetson" || k == "v5") return NOT_SWITCHED;
  if (k != "servo") return "unknown line";
  if (on && estop) return "E-STOP is pressed: release it first";
  handleCmd(on ? "{\"c\":\"mot\",\"v\":1}" : "{\"c\":\"mot\",\"v\":0}");   // same path as the dashboard
  pushNow = true;
  return "ok";
}

String cmdWhReset() {
  wh = 0;
  for (int i = 0; i < 3; i++) lineWh[i] = 0;
  pushNow = true;
  return "ok";
}

// ---------- Wi-Fi "PowerMonitor" (Windows app) ----------
void reply(const String &r) { server.send(r == "ok" ? 200 : 400, "text/plain", r); }

void handleData() {
  readLines();
  char buf[1024];
  int n = snprintf(buf, sizeof(buf),
    "{\"v\":%.3f,\"a\":%.4f,\"wh\":%.6f,\"tlim\":%.3f,\"ttrip\":0,\"estop\":%d,\"sv\":%.2f,"
    "\"idle\":0,\"ok\":[%d,%d,%d],\"up\":%lu,\"lines\":[",
    busV, totalA(), wh, TOTAL_LIMIT_A, (int)estop, lineV[L_SERVO],
    (int)!demoData, (int)!demoData, (int)!demoData, (unsigned long)uptimeS());
  for (int i = 0; i < 3 && n < (int)sizeof(buf); i++) {
    n += snprintf(buf + n, sizeof(buf) - n,
      "%s{\"k\":\"%s\",\"on\":%d,\"trip\":%d,\"a\":%.4f,\"v\":%.3f,\"wh\":%.6f,\"lim\":%.3f}",
      i ? "," : "", KEYS[i], (int)lineOn(i), (int)(i == L_SERVO && tripped),
      lineA[i], lineV[i], lineWh[i], LIMIT_A[i]);
  }
  if (n < (int)sizeof(buf)) snprintf(buf + n, sizeof(buf) - n, "]}");
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", buf);
}

// whole blob in one response; runs inside loop(), so the ring cannot change meanwhile
void handleHistory() {
  size_t total = histBlobSize();
  server.sendHeader("Cache-Control", "no-store");
  server.setContentLength(total);
  server.send(200, "application/octet-stream", "");
  uint8_t buf[1024];
  for (size_t off = 0; off < total; ) {
    size_t n = histRead(off, buf, sizeof(buf));
    server.sendContent((const char *)buf, n);
    off += n;
  }
}

// ---------- Bluetooth "PowerMonitor" (iPhone app) ----------
// Callbacks run in the Bluetooth task, so they only queue the command text; appLinkTick() runs it.
BLEServer         *bleServer = nullptr;
BLECharacteristic *chTelem = nullptr, *chReply = nullptr, *chHistory = nullptr;
QueueHandle_t      bleCmdQueue;
struct BleCmd { char text[48]; };
uint32_t lastBleMs = 0;

const size_t HIST_CHUNK = 180;   // + 2-byte offset = 182 = MTU 185 - 3
bool     histStreaming = false;
size_t   histStreamOff = 0, histStreamLen = 0;
uint32_t histStreamStartMs = 0, histChunkMs = 0;

String startHistStream() {
  if (histStreaming) histUnfreeze();
  histFrozen = true;
  histStreaming = true;
  histStreamOff = 0;
  histStreamLen = histBlobSize();
  histStreamStartMs = histChunkMs = millis();
  return "ok";
}

void streamHistory() {
  if (!histStreaming || millis() - histChunkMs < 15) return;
  histChunkMs = millis();
  if (histStreamOff >= histStreamLen || millis() - histStreamStartMs > 10000 ||
      bleServer->getConnectedCount() == 0) {
    histStreaming = false;
    histUnfreeze();
    return;
  }
  uint8_t b[2 + HIST_CHUNK];
  uint16_t off = histStreamOff;
  memcpy(b, &off, 2);
  size_t n = histRead(histStreamOff, b + 2, min(HIST_CHUNK, histStreamLen - histStreamOff));
  chHistory->setValue(b, n + 2);
  chHistory->notify();
  histStreamOff += n;
}

class ServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer *s) override {
    Serial.println("Bluetooth: app connected");
    BLEDevice::startAdvertising();   // keep advertising so a second phone can join
  }
  void onDisconnect(BLEServer *s) override {
    Serial.println("Bluetooth: app disconnected");
    BLEDevice::startAdvertising();
  }
};

class CommandCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    String v = c->getValue();
    BleCmd cmd = {};
    strncpy(cmd.text, v.c_str(), sizeof(cmd.text) - 1);
    xQueueSend(bleCmdQueue, &cmd, 0);
  }
};

String runTextCommand(String t) {
  t.trim();
  int s1 = t.indexOf(' ');
  String verb = s1 < 0 ? t : t.substring(0, s1);
  String rest = s1 < 0 ? "" : t.substring(s1 + 1);
  rest.trim();
  int s2 = rest.indexOf(' ');
  String arg1 = s2 < 0 ? rest : rest.substring(0, s2);
  String arg2 = s2 < 0 ? "" : rest.substring(s2 + 1);
  arg2.trim();

  if (verb == "set")     return cmdSet(arg1, arg2 == "1");
  if (verb == "limit")   return FIXED_LIMITS;
  if (verb == "zero")    return NO_ZERO;
  if (verb == "whreset") return cmdWhReset();
  if (verb == "hist")    return startHistStream();
  return "unknown command";
}

void putF32(uint8_t *p, float f) { memcpy(p, &f, 4); }

void sendTelemetry() {
  readLines();
  uint8_t b[TELEM_LEN] = {};
  b[0] = 1;
  b[1] = (estop ? 2 : 0) | (demoData ? 0 : (4 | 8 | 16));   // b0: the input has fuse F0, no trip
  uint32_t up = uptimeS();
  memcpy(b + 2, &up, 4);
  putF32(b + 6,  busV);
  putF32(b + 10, totalA());
  putF32(b + 14, wh);
  putF32(b + 18, TOTAL_LIMIT_A);
  putF32(b + 22, lineV[L_SERVO]);
  putF32(b + 26, 0);
  for (int i = 0; i < 3; i++) {
    uint8_t *p = b + 30 + i * 17;
    p[0] = (lineOn(i) ? 1 : 0) | (i == L_SERVO && tripped ? 2 : 0);
    putF32(p + 1,  lineA[i]);
    putF32(p + 5,  lineV[i]);
    putF32(p + 9,  (float)lineWh[i]);
    putF32(p + 13, LIMIT_A[i]);
  }
  chTelem->setValue(b, TELEM_LEN);
  if (bleServer->getConnectedCount() > 0) chTelem->notify();
}

void setupBle() {
  bleCmdQueue = xQueueCreate(8, sizeof(BleCmd));
  BLEDevice::init(BLE_NAME);
  BLEDevice::setMTU(185);   // telemetry is 81 bytes, needs MTU >= 84 (iOS asks for 185+)
  bleServer = BLEDevice::createServer();
  bleServer->setCallbacks(new ServerCb());

  BLEService *svc = bleServer->createService(UUID_SERVICE);
  chTelem = svc->createCharacteristic(UUID_TELEM,
              BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  chTelem->addDescriptor(new BLE2902());
  BLECharacteristic *chCmd = svc->createCharacteristic(UUID_COMMAND,
              BLECharacteristic::PROPERTY_WRITE);
  chCmd->setCallbacks(new CommandCb());
  chReply = svc->createCharacteristic(UUID_REPLY,
              BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  chReply->addDescriptor(new BLE2902());
  chHistory = svc->createCharacteristic(UUID_HISTORY, BLECharacteristic::PROPERTY_NOTIFY);
  chHistory->addDescriptor(new BLE2902());
  svc->start();

  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(UUID_SERVICE);
  adv->setScanResponse(true);   // name goes into the scan response, the 128-bit UUID fills the advert
  BLEDevice::startAdvertising();
}

void handleBle() {
  BleCmd cmd;
  while (xQueueReceive(bleCmdQueue, &cmd, 0) == pdTRUE) {
    String r = runTextCommand(cmd.text);
    Serial.printf("Bluetooth command \"%s\" -> %s\n", cmd.text, r.c_str());
    chReply->setValue(r);
    if (bleServer->getConnectedCount() > 0) chReply->notify();
  }
  streamHistory();
  if (pushNow || millis() - lastBleMs >= 500) {
    pushNow = false;
    lastBleMs = millis();
    sendTelemetry();
  }
}

}  // namespace

void appLinkSetup(bool demo) {
  demoData = demo;
  WiFi.softAP(AP_SSID, AP_PASS);
  server.on("/", [] { server.send(200, "text/plain", "Power Box. Live data: /data"); });
  server.on("/data", handleData);
  server.on("/set", [] { reply(cmdSet(server.arg("line"), server.arg("on") == "1")); });
  server.on("/limit", [] { reply(FIXED_LIMITS); });
  server.on("/zero", [] { reply(NO_ZERO); });
  server.on("/whreset", [] { reply(cmdWhReset()); });
  server.on("/history", handleHistory);
  server.onNotFound([] { server.send(404, "text/plain", "not found"); });
  server.begin();

  setupBle();

  readLines();
  prevLive = motorLive();
  prevTrip = tripped;
  prevEstop = estop;
  lastSampleMs = slotStartMs = millis();
  logEvent(EV_BOOT, -1, 0);
  Serial.printf("App link: Bluetooth \"%s\", Wi-Fi \"%s\" at http://%s\n",
                BLE_NAME, AP_SSID, WiFi.softAPIP().toString().c_str());
}

void appLinkTick() {
  server.handleClient();
  if (millis() - lastSampleMs >= 20) sampleLines();
  watchEvents();
  handleBle();
}
