export const VIEWS = [
  { id: "stack", label: "Stack" },
  { id: "traffic", label: "Traffic" },
  { id: "city", label: "City" },
  { id: "services", label: "Services" },
  { id: "links", label: "Links" },
];

export const CONSOLES = [
  { href: "http://127.0.0.1:3000/d/refmsbench-scenarios", label: "Grafana" },
  {
    href: "http://127.0.0.1:5601/app/dashboards#/view/refmsbench-logs",
    label: "Kibana",
  },
  { href: "http://127.0.0.1:16686", label: "Jaeger" },
  { href: "http://127.0.0.1:9090", label: "Prometheus" },
  { href: "http://127.0.0.1:15672", label: "RabbitMQ" },
];

export const APP_LOGINS = [
  {
    href: "http://127.0.0.1:3101",
    label: "User",
    email: "passenger@refmsbench.local",
    password: "correct-horse-battery",
  },
  {
    href: "http://127.0.0.1:3102",
    label: "Driver",
    email: "driver@refmsbench.local",
    password: "correct-horse-battery",
  },
  {
    href: "http://127.0.0.1:3103",
    label: "Admin",
    email: "admin@refmsbench.local",
    password: "refmsbench-admin",
  },
];

export const GRAFANA_VIEWS = [
  { href: "http://127.0.0.1:3000/d/refmsbench-scenarios", label: "Scenarios" },
  { href: "http://127.0.0.1:3000/d/refmsbench-fleet", label: "Fleet" },
  { href: "http://127.0.0.1:3000/d/refmsbench-overview", label: "Overview" },
  { href: "http://127.0.0.1:3000/d/refmsbench-business", label: "Business" },
  { href: "http://127.0.0.1:3000/d/refmsbench-service", label: "Picker" },
];

export const THEME_OPTIONS = [
  { value: "light", label: "Light" },
  { value: "auto", label: "Auto" },
  { value: "dark", label: "Dark" },
];

export const JOB_ACTIONS = [
  { id: "doctor", label: "Doctor" },
  { id: "smoke", label: "Smoke" },
  { id: "reset", label: "Reset" },
  { id: "obs-proof", label: "Obs proof" },
];

export const STACK_PANES = [
  { id: "launch", label: "Launch" },
  { id: "fleet", label: "Fleet" },
];
