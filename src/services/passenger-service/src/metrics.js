const counts = new Map();

export function inc(name, labels) {
  const key = JSON.stringify([name, labels]);
  counts.set(key, (counts.get(key) || 0) + 1);
}

export function render(serviceName) {
  const groups = new Map();
  for (const [key, n] of counts) {
    const [name, labels] = JSON.parse(key);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({ labels, n });
  }
  let out = "";
  for (const [name, rows] of groups) {
    out += `# TYPE ${name} counter\n`;
    for (const row of rows) {
      const labels = Object.entries(row.labels)
        .map(([k, v]) => `${k}="${v}"`)
        .join(",");
      out += `${name}{service="${serviceName}",${labels}} ${row.n}\n`;
    }
  }
  return out;
}
