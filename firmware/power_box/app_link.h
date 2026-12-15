#pragma once
// Power Monitor App link: Bluetooth and Wi-Fi "PowerMonitor", same interface as the first prototype.
// See app_link.cpp.

void appLinkSetup(bool demo);   // call in setup(), after WiFi.mode(WIFI_AP_STA) and before WiFi.begin()
void appLinkTick();             // call in every loop()
