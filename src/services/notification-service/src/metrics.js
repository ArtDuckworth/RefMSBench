const dispatched = new Map();
const offers = new Map();

export function dispatchedTotal(notificationType, result) {
  const key = `${notificationType}|${result}`;
  dispatched.set(key, (dispatched.get(key) || 0) + 1);
}

export function offerResult(result) {
  offers.set(result, (offers.get(result) || 0) + 1);
}

export function render(serviceName) {
  let out = "# HELP refmsbench_notifications_dispatched_total Notifications consumed\n# TYPE refmsbench_notifications_dispatched_total counter\n";
  for (const [key, n] of dispatched) {
    const [notificationType, result] = key.split("|");
    out += `refmsbench_notifications_dispatched_total{service="${serviceName}",notification_type="${notificationType}",result="${result}"} ${n}\n`;
  }
  out += "# HELP refmsbench_driver_offer_results_total Driver offer results\n# TYPE refmsbench_driver_offer_results_total counter\n";
  for (const [result, n] of offers) {
    out += `refmsbench_driver_offer_results_total{service="${serviceName}",result="${result}"} ${n}\n`;
  }
  return out;
}
