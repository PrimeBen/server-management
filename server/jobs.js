// Jobs behind the progress bars. Every state change reaches the browsers at once; pure progress ticks
// (one per downloaded chunk) at most every `every` ms per job, the latest one always arrives.
module.exports = function createJobs(broadcast, { every = 250, keep = 50 } = {}) {
  const jobs = new Map();
  const sentAt = new Map();
  const timers = new Map();
  const send = id => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (!jobs.has(id)) return; // pruned meanwhile
    sentAt.set(id, Date.now());
    broadcast('job', jobs.get(id));
  };

  // Finished jobs beyond the newest `keep` are dropped: every new browser connection gets the whole list.
  function prune() {
    let extra = jobs.size + 1 - keep; // +1: room for the job being added
    for (const [id, j] of jobs) {
      if (extra <= 0) break;
      // only finished ones: 'entpackt' is still running
      if (j.state === 'fertig' || j.state === 'fehler') { jobs.delete(id); sentAt.delete(id); clearTimeout(timers.get(id)); timers.delete(id); extra--; }
    }
  }

  function job(id, patch) {
    const prev = jobs.get(id);
    if (!prev && !patch.id) return null; // a late update for a job pruned meanwhile would show up without a title
    if (!prev) prune();
    const j = { ...prev, ...patch };
    // started again: to the end, so the list (newest last) shows it
    if (prev && prev.state !== 'lädt' && j.state === 'lädt') jobs.delete(id);
    jobs.set(id, j);
    const keys = Object.keys(patch);
    const tick = keys.length > 0 && keys.every(k => k === 'progress' || k === 'bytes');
    const wait = every - (Date.now() - (sentAt.get(id) || 0));
    if (!tick || wait <= 0) send(id);
    else if (!timers.has(id)) timers.set(id, setTimeout(() => send(id), wait));
    return j;
  }

  // Dismiss from the list (all browsers). A running job is not dismissable: it would just reappear on its next update.
  const finished = j => j.state === 'fertig' || j.state === 'fehler';
  function drop(id) {
    jobs.delete(id); sentAt.delete(id); clearTimeout(timers.get(id)); timers.delete(id);
    broadcast('job-removed', { id });
  }
  function remove(id) {
    const j = jobs.get(id);
    if (!j) return 'gone';
    if (!finished(j)) return 'running';
    drop(id);
    return 'ok';
  }
  const removeFinished = () => [...jobs].filter(([, j]) => finished(j)).map(([id]) => drop(id)).length;
  return { jobs, job, remove, removeFinished };
};
