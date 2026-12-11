const authorizations = new Map();
const confirmations = new Map();

export function authorization(kind, result) {
  const key = `${kind}|${result}`;
  authorizations.set(key, (authorizations.get(key) || 0) + 1);
}

export function confirmation(result) {
  confirmations.set(result, (confirmations.get(result) || 0) + 1);
}

export function render(serviceName) {
  let out = "# HELP refmsbench_payment_authorizations_total Payment authorizations\n# TYPE refmsbench_payment_authorizations_total counter\n";
  for (const [key, n] of authorizations) {
    const [kind, result] = key.split("|");
    out += `refmsbench_payment_authorizations_total{service="${serviceName}",kind="${kind}",result="${result}"} ${n}\n`;
  }
  out += "# HELP refmsbench_payment_confirmations_total Payment confirmations\n# TYPE refmsbench_payment_confirmations_total counter\n";
  for (const [result, n] of confirmations) {
    out += `refmsbench_payment_confirmations_total{service="${serviceName}",result="${result}"} ${n}\n`;
  }
  return out;
}
