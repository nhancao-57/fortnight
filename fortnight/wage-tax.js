'use strict';

const defaultWithholdingScale = '2';
const noTfnRates = { residentNoTfn: 47, foreignNoTfn: 45 };
const foreignResidentBands = [
  [2596, 0.3000, 0.3000],
  [3653, 0.3700, 181.7308],
  [Infinity, 0.4500, 474.0385]
];

// ATO NAT 1004. Each row lists the exclusive weekly earnings limit, a, and b.
const withholdingBands2026 = {
  1: [
    [188, 0.1500, 0.1500],
    [371, 0.2084, 11.0185],
    [515, 0.1790, 0.1066],
    [932, 0.3227, 74.1674],
    [2246, 0.3200, 71.6508],
    [3303, 0.3900, 228.8816],
    [Infinity, 0.4700, 493.1893]
  ],
  2: [
    [362, 0, 0],
    [538, 0.1500, 54.3462],
    [673, 0.2500, 108.2135],
    [721, 0.1700, 54.3473],
    [865, 0.1790, 60.8377],
    [1282, 0.3227, 185.1935],
    [2596, 0.3200, 181.7319],
    [3653, 0.3900, 363.4627],
    [Infinity, 0.4700, 655.7704]
  ],
  3: foreignResidentBands,
  5: [
    [362, 0, 0],
    [721, 0.1500, 54.3462],
    [865, 0.1590, 60.8365],
    [1282, 0.3027, 185.1923],
    [2596, 0.3000, 181.7308],
    [3653, 0.3700, 363.4615],
    [Infinity, 0.4500, 655.7692]
  ],
  6: [
    [362, 0, 0],
    [721, 0.1500, 54.3462],
    [865, 0.1590, 60.8365],
    [908, 0.3027, 185.1923],
    [1135, 0.3527, 230.6135],
    [1282, 0.3127, 185.1923],
    [2596, 0.3100, 181.7308],
    [3653, 0.3800, 363.4615],
    [Infinity, 0.4600, 655.7692]
  ]
};

const withholdingBands2024 = {
  1: [
    [150, 0.1600, 0.1600],
    [371, 0.2117, 7.7550],
    [515, 0.1890, -0.6702],
    [932, 0.3227, 68.2367],
    [2246, 0.3200, 65.7202],
    [3303, 0.3900, 222.9510],
    [Infinity, 0.4700, 487.2587]
  ],
  2: [
    [361, 0, 0],
    [500, 0.1600, 57.8462],
    [625, 0.2600, 107.8462],
    [721, 0.1800, 57.8462],
    [865, 0.1890, 64.3365],
    [1282, 0.3227, 180.0385],
    [2596, 0.3200, 176.5769],
    [3653, 0.3900, 358.3077],
    [Infinity, 0.4700, 650.6154]
  ],
  3: foreignResidentBands,
  5: [
    [361, 0, 0],
    [721, 0.1600, 57.8462],
    [865, 0.1690, 64.3365],
    [1282, 0.3027, 180.0385],
    [2596, 0.3000, 176.5769],
    [3653, 0.3700, 358.3077],
    [Infinity, 0.4500, 650.6154]
  ],
  6: [
    [361, 0, 0],
    [721, 0.1600, 57.8462],
    [843, 0.1690, 64.3365],
    [865, 0.2190, 106.4962],
    [1053, 0.3527, 222.1981],
    [1282, 0.3127, 180.0385],
    [2596, 0.3100, 176.5769],
    [3653, 0.3800, 358.3077],
    [Infinity, 0.4600, 650.6154]
  ]
};

function isWithholdingScale(scale) {
  return typeof scale === 'string' &&
    (Object.hasOwn(withholdingBands2026, scale) || Object.hasOwn(noTfnRates, scale));
}

function fortnightlyWithholding(gross, payDate, scale) {
  if (payDate < '2024-07-01' || payDate >= '2027-07-01') return null;
  if (Object.hasOwn(noTfnRates, scale)) {
    return Math.floor(Math.floor(gross) * noTfnRates[scale] / 100);
  }

  const bands = payDate < '2026-07-01' ? withholdingBands2024 : withholdingBands2026;
  const weeklyDollars = Math.floor(gross / 2);
  const [, a, b] = bands[scale].find(([limit]) => weeklyDollars < limit);
  // Apply y = ax - b in millionths of a dollar so half-dollar ties round up.
  const weeklyCents = weeklyDollars * 100 + 99;
  const weeklyTax = (Math.round(a * 10000) * weeklyCents - Math.round(b * 10000) * 100) / 1000000;
  return Math.max(0, Math.round(weeklyTax)) * 2;
}
