# Power Box

Power distribution and monitoring unit for the **Auto-Optimizing Monitor Arm**, a senior capstone project at The George Washington University (ECE 4920W, 2026–2027).
Power subsystem and PCB: Mykyta Skyba.

**[Open the 3D model and live dashboard →](https://sk1ban312.github.io/power-box/)**

<img src="docs/assets/photo_box.jpg" alt="3D-printed Power Box enclosure" width="49%"> <img src="docs/assets/photo_pcb.jpg" alt="Power Box PCB inside the enclosure" width="49%">

## What it does

- Powers the whole arm from one 12 V wall adapter: Jetson Orin Nano, four servos, the servo bus and a stepper.
- Protects every branch: 20 A main fuse, reverse-polarity P-MOSFET, TVS surge clamp, 5 A Jetson fuse and a PTC fuse on each motor port.
- Measures the Jetson and motor currents with two 16-bit INA226 sensors.
- Switches the motor line with a soft-start P-MOSFET. A hardware E-STOP cuts the motors in about 3 ms while the Jetson keeps running.
- An ESP32 trips the motor line on overcurrent and streams live data to a web dashboard (MQTT) and to the Jetson (UART).

## Specifications

| | |
|---|---|
| Input | 12 V from a MEAN WELL GST280A12 adapter (21 A, 252 W) |
| Load | 195 W worst case, 126 W typical |
| PCB | 100 × 100 mm, 2 layers, 1 oz copper |
| Outputs | Jetson DC jack, 4 servo ports, servo bus, stepper driver, Teensy signals, UART to Jetson |
| Sensing | INA226: motors 2 mΩ shunt (40.96 A range), Jetson 20 mΩ shunt (0.125 mA steps) |
| Protection | Fuses 20 A / 5 A, PTC 4 A hold per motor port, TVS clamp 21.2 V, firmware trip 8 A in 40 ms |
| Enclosure | 3D-printed PLA, 105 × 105 × 42 mm |

## Architecture

```mermaid
flowchart LR
  W[Wall outlet] --> A[12 V adapter]
  A --> IN
  subgraph PB[Power Box]
    IN[Input protection<br/>fuse · MOSFET · TVS] --> JL[Jetson line<br/>fuse · INA226]
    IN --> ML[Motor line<br/>INA226 · MOSFET switch · PTCs]
    IN --> BR[ESP32 + 5 V regulator]
    ES[E-STOP] --> ML
    BR --> ML
  end
  JL --> J[Jetson Orin Nano]
  ML --> S[Servos · stepper]
  BR -- MQTT --> D[Live dashboard]
  BR -- UART --> J
```

## Repository

| Folder | Contents |
|---|---|
| [docs/](docs/) | 3D model and live dashboard (three.js, MQTT), served by GitHub Pages |
| [firmware/power_box/](firmware/power_box/) | ESP32 firmware (Arduino, PubSubClient). `app_link.cpp` also serves the Power Monitor App over Bluetooth and Wi-Fi "PowerMonitor" (Partition Scheme: Huge APP) |
| [hardware/](hardware/) | Gerbers, enclosure STL, bill of materials, design calculations |

## Status

- **Dec 2026:** PCB fabricated, enclosure printed, parts ordered. The firmware runs on the ESP32; until the board is assembled it has no sensors, so it reports 0 V and 0 A.
- **Spring 2027:** board assembly, bench tests against the specification, integration with the Jetson and one app for the whole arm.
