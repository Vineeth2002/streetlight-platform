/*
 * GVMC Visakhapatnam Smart Streetlight Pole Sensor Node
 * Hardware: ESP32 DevKit + PZEM-004T v3.0 AC Energy Sensor (100A Split-Core CT)
 *
 * Wiring:
 *   PZEM 5V  -> ESP32 5V (VIN)
 *   PZEM GND -> ESP32 GND
 *   PZEM TX  -> ESP32 GPIO 16 (RX2)
 *   PZEM RX  -> ESP32 GPIO 17 (TX2)
 *   CT Coil  -> Clipped around Live (Phase) wire feeding the LED luminaire
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <PZEM004Tv30.h>

// 1. Configure Network & Backend Credentials
const char* WIFI_SSID     = "YOUR_WIFI_OR_4G_HOTSPOT";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* API_URL       = "https://streetlight-platform.onrender.com/api/v1/telemetry/node";
const char* GATEWAY_KEY   = "gvmc_live_PASTE_YOUR_ADMIN_GENERATED_KEY_HERE";
const char* POLE_NUMBER   = "VSP-N-00001";

// 2. Initialize PZEM-004T on Serial2 (RX=16, TX=17)
PZEM004Tv30 pzem(Serial2, 16, 17);

const unsigned long SEND_INTERVAL_MS = 15000; // Send every 15 seconds
unsigned long lastSend = 0;

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nConnected! IP: " + WiFi.localIP().toString());
}

void loop() {
  if (millis() - lastSend < SEND_INTERVAL_MS) return;
  lastSend = millis();

  float voltage = pzem.voltage();
  float current = pzem.current();
  float power   = pzem.power();
  float pf      = pzem.pf();

  // Handle zero-voltage / open-circuit reads cleanly
  if (isnan(voltage)) voltage = 0.0;
  if (isnan(current)) current = 0.0;
  if (isnan(power))   power   = 0.0;
  if (isnan(pf))      pf      = 0.0;

  String payload = "{";
  payload += "\"pole_number\":\"" + String(POLE_NUMBER) + "\",";
  payload += "\"voltage_rms\":"   + String(voltage, 2) + ",";
  payload += "\"current_rms\":"   + String(current, 3) + ",";
  payload += "\"active_power\":"  + String(power, 2) + ",";
  payload += "\"power_factor\":"  + String(pf, 2) + ",";
  payload += "\"cabinet_on\":true";
  payload += "}";

  Serial.println("Sending: " + payload);

  if (WiFi.status() == WL_CONNECTED) {
    WiFiClientSecure client;
    client.setInsecure(); // Use root CA cert in production rollout
    HTTPClient http;
    http.begin(client, API_URL);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-API-Key", GATEWAY_KEY);

    int code = http.POST(payload);
    Serial.printf("HTTP %d -> %s\n", code, http.getString().c_str());
    http.end();
  }
}
