/*
 * Usage:
 *   node hardware/simulate_cabinet_heartbeat.js <API_URL> <X_API_KEY> <CABINET_SERIAL> [ON|OFF]
 */

const apiUrl       = process.argv[2] || 'https://streetlight-platform.onrender.com/api/v1/telemetry/cabinet';
const apiKey       = process.argv[3] || '';
const cabinetNo    = process.argv[4] || 'CCMS-W02-01';
const contactorOpt = (process.argv[5] || 'ON').toUpperCase();

if (!apiKey) {
  console.error('Missing X-API-Key. Usage: node hardware/simulate_cabinet_heartbeat.js <API_URL> <X_API_KEY> <CABINET_SERIAL> [ON|OFF]');
  process.exit(1);
}

const isOn = contactorOpt !== 'OFF';
const payload = {
  cabinet_serial_no: cabinetNo,
  contactor_status:  isOn ? 'ON' : 'OFF',
  voltage_rms:       isOn ? 231.0 : 0.0,
  current_rms:       isOn ? 14.6 : 0.0,
  power_factor:      isOn ? 0.95 : 0.0,
  timestamp:         new Date().toISOString(),
};

(async () => {
  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    },
    body: JSON.stringify(payload),
  });
  const body = await res.text();
  console.log(`Status ${res.status} (${cabinetNo} contactor=${payload.contactor_status}):`, body);
})();
