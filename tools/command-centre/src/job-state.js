// Local operator protocol, shared only by this tool's server and browser.
export const isJobActive = (job) =>
  ["running", "stopping"].includes(job.status);

export function initialJob(session) {
  return {
    status: "idle",
    kind: null,
    startedAt: null,
    endedAt: null,
    exitCode: null,
    recipe: [],
    revision: 0,
    session,
    cleanupPending: false,
    logFollow: false,
  };
}

export function transitionJob(job, event, at = new Date().toISOString()) {
  let patch;
  switch (event.type) {
    case "start":
      requireState(!isJobActive(job) && !job.cleanupPending, event, job);
      patch = {
        status: "running",
        kind: event.kind,
        recipe: event.recipe,
        startedAt: at,
        endedAt: null,
        exitCode: null,
      };
      break;
    case "finish":
      requireState(job.status === "running", event, job);
      patch = {
        status: event.code === 0 ? "ok" : "fail",
        endedAt: at,
        exitCode: event.code,
      };
      break;
    case "stop":
      requireState(job.status === "running" || job.cleanupPending, event, job);
      patch = { status: "stopping" };
      break;
    case "stopped":
      requireState(job.status === "stopping", event, job);
      patch = {
        status: "idle",
        cleanupPending: false,
        endedAt: at,
        exitCode: null,
      };
      break;
    case "cleanupFailed":
      requireState(job.status === "stopping", event, job);
      patch = {
        status: "fail",
        cleanupPending: true,
        endedAt: at,
        exitCode: 1,
      };
      break;
    case "logs":
      patch = { logFollow: event.following };
      break;
    default:
      throw new Error(`Unknown job event: ${event.type}`);
  }
  return { ...job, ...patch, revision: job.revision + 1 };
}

function requireState(allowed, event, job) {
  if (!allowed) throw new Error(`Cannot ${event.type} a ${job.status} job`);
}

// A delayed poll from an old process must not replace a newer server session.
export function createJobReceiver(initial = initialJob(null)) {
  let current = initial;
  const retired = new Set();
  return (incoming) => {
    if (!incoming) return current;
    if (incoming.session && retired.has(incoming.session)) return current;
    if (
      incoming.session === current.session &&
      incoming.revision < current.revision
    )
      return current;
    if (current.session && incoming.session !== current.session)
      retired.add(current.session);
    current = incoming;
    return current;
  };
}
