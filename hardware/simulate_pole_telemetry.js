/*
 * Usage:
 *   node hardware/simulate_pole_telemetry.js <API_URL> <X_API_KEY> <POLE_NUMBER> [SCENARIO]
 * Scenarios:
 *   healthy      -> V=230V, I=0.32A, PF=0.96, cabinet_on=true
 *   driver_fault -> V=230V, I=0.00A, PF=0.00, cabinet_on=true
 *   line_fault   -> V=0.0V,  I=0.00A, PF=0.00, cabinet_on=true
 */

const apiUrl     = process.argv[2] || 'https://streetlight-platform.onrender.com/api/v1/telemetry/node';
const apiKey     = process.argv[3] || '';
const poleNumber = process.argv[4] || 'VSP-N-9001';
const scenario   = (process.argv[5] || 'healthy').toLowerCase();

if (!apiKey) {
  console.error('Missing X-API-Key. Usage: node hardware/simulate_pole_telemetry.js <API_URL> <X_API_KEY> <POLE_NUMBER> [healthy|driver_fault|line_fault]');
  process.exit(1);
}

const profiles = {
  healthy:      { voltage_rms: 230.4, current_rms: 0.32, active_power: 70.8, power_factor: 0.96, cabinet_on: true },
  driver_fault: { voltage_rms: 229.8, current_rms: 0.00, active_power: 0.0,  power_factor: 0.00, cabinet_on: true },
  line_fault:   { voltage_rms: 0.0,   current_rms: 0.00, active_power: 0.0,  power_factor: 0.00, cabinet_on: true },
};

const payload = {
  pole_number: poleNumber,
  ...(profiles[scenario] || profiles.healthy),
  timestamp: new Date().toISOString(),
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
  console.log(`Status ${res.status} (${scenario} on ${poleNumber}):`, body);
})();
