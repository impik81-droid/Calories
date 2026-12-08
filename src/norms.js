// Mifflin–St Jeor, затем БЖУ. Калории цели всегда равны белки×4 + углеводы×4 + жиры×9.

function clamp(n, min, max, fallback) {
  const x = Number(n);
  if (!Number.isFinite(x)) return fallback;
  return Math.min(max, Math.max(min, x));
}

export function mifflinBmr({ sex, weight, height, age }) {
  const base = 10 * weight + 6.25 * height - 5 * age;
  return sex === 'm' ? base + 5 : base - 161;
}

export function computeNorm(input) {
  const src = input && typeof input === 'object' ? input : {};
  const sex = src.sex === 'm' ? 'm' : src.sex === 'f' ? 'f' : '';
  const age = Number(src.age);
  const height = Number(src.height);
  const weight = Number(src.weight);
  const activity = Number(src.activity);
  const goal = src.goal === 'gain' || src.goal === 'keep' ? src.goal : src.goal === 'lose' ? 'lose' : '';
  if (sex !== 'm' && sex !== 'f') return { error: 'sex' };
  if (!(age >= 14 && age <= 90)) return { error: 'age' };
  if (!(height >= 120 && height <= 230)) return { error: 'height' };
  if (!(weight >= 35 && weight <= 250)) return { error: 'weight' };
  if (!(activity >= 1.1 && activity <= 2.2)) return { error: 'activity' };
  if (!goal) return { error: 'goal' };

  let pace = 0;
  if (goal === 'lose') pace = clamp(src.pace, 0.1, 1, 0.5);
  else if (goal === 'gain') pace = clamp(src.pace, 0.1, 0.75, 0.25);

  const bmr = mifflinBmr({ sex, weight, height, age });
  const tdee = bmr * activity;
  const delta = (pace * 7700) / 7;
  let target = goal === 'lose' ? tdee - delta : goal === 'gain' ? tdee + delta : tdee;
  const floor = Math.max(sex === 'm' ? 1500 : 1200, Math.round(bmr));
  let limited = false;
  if (goal === 'lose' && target < floor) {
    target = floor;
    limited = true;
  }
  target = Math.round(target);

  const proteinPer = goal === 'lose' ? 2 : goal === 'gain' ? 1.8 : 1.6;
  let p = Math.round(proteinPer * weight);
  let f = Math.round(0.9 * weight);
  let c = Math.round((target - p * 4 - f * 9) / 4);
  if (c < 50) {
    f = Math.round(0.6 * weight);
    c = Math.round((target - p * 4 - f * 9) / 4);
  }
  if (c < 20) {
    f = Math.round(0.6 * weight);
    const room = target - 20 * 4 - f * 9;
    const minP = Math.round(1.2 * weight);
    p = Math.max(minP, Math.min(p, Math.floor(Math.max(0, room) / 4)));
    c = Math.round((target - p * 4 - f * 9) / 4);
    if (c < 0) c = 0;
  }
  let drift = target - (p * 4 + c * 4 + f * 9);
  while (drift >= 4 && c < 900) {
    c += 1;
    drift -= 4;
  }
  while (drift <= -4 && c > 0) {
    c -= 1;
    drift += 4;
  }
  const kcal = p * 4 + c * 4 + f * 9;
  return {
    p, f, c, kcal, bmr: Math.round(bmr), tdee: Math.round(tdee), target, limited, pace, proteinPer,
    goal, sex, age, height, weight, activity,
  };
}
