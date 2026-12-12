/* @craft-kit/primitives v0.3 — Two-zone trust visual DecisionCard + SettleGuard (Anomaly pattern) */

export function createDecisionCard({
  container = null,
  title = 'Decision',
  subtitle = '',
  verifiedTitle = 'Verified Facts',
  verifiedFacts = [],
  unverifiedLabel = 'Unverified',
  unverifiedRationale = '',
  approveLabel = 'Approve',
  rejectLabel = 'Reject',
  settleMs = 600,
  onApprove,
  onReject,
  now = () => Date.now(),
} = {}) {
  let mountedAt = now();
  let decisionState = 'pending';
  let settleTimer = null;
  let element = null;
  let approveBtn = null;
  let rejectBtn = null;
  let statusBadge = null;
  let guardHint = null;

  function remainingSettleMs() {
    if (!Number.isFinite(settleMs) || settleMs <= 0) return 0;
    return Math.max(0, Math.round(settleMs - (now() - mountedAt)));
  }

  function isSettled() {
    return remainingSettleMs() === 0;
  }

  function clearSettleTimer() {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  }

  function syncSettleUi() {
    const settled = isSettled();
    if (approveBtn) {
      const locked = decisionState !== 'pending' || !settled;
      approveBtn.setAttribute('data-settling', settled ? 'false' : 'true');
      approveBtn.setAttribute('aria-disabled', locked ? 'true' : 'false');
      approveBtn.disabled = decisionState !== 'pending';
    }
    if (rejectBtn) {
      rejectBtn.disabled = decisionState !== 'pending';
    }
    if (guardHint) {
      guardHint.textContent = decisionState !== 'pending'
        ? (decisionState === 'approved' ? 'Approved' : 'Rejected')
        : (settled ? 'Ready · SettleGuard clear' : `Reviewing facts (${settleMs}ms SettleGuard)…`);
    }
    if (statusBadge) {
      if (decisionState === 'approved') {
        statusBadge.textContent = 'Approved';
        statusBadge.setAttribute('data-tone', 'pos');
      } else if (decisionState === 'rejected') {
        statusBadge.textContent = 'Rejected';
        statusBadge.setAttribute('data-tone', 'neg');
      } else {
        statusBadge.textContent = settled ? 'Awaiting call' : 'Settling…';
        statusBadge.setAttribute('data-tone', settled ? 'accent' : 'warn');
      }
    }
    if (element) {
      element.setAttribute('data-decision-state', decisionState);
      element.setAttribute('data-settled', settled ? 'true' : 'false');
    }
  }

  function scheduleSettle() {
    clearSettleTimer();
    const wait = remainingSettleMs();
    if (wait > 0 && typeof setTimeout === 'function') {
      settleTimer = setTimeout(() => {
        settleTimer = null;
        syncSettleUi();
      }, wait + 5);
    }
    syncSettleUi();
  }

  function approve() {
    if (decisionState !== 'pending') return false;
    if (!isSettled()) return false;
    decisionState = 'approved';
    clearSettleTimer();
    syncSettleUi();
    if (typeof onApprove === 'function') {
      onApprove({ title, verifiedFacts, unverifiedRationale });
    }
    return true;
  }

  function reject() {
    if (decisionState !== 'pending') return false;
    decisionState = 'rejected';
    clearSettleTimer();
    syncSettleUi();
    if (typeof onReject === 'function') {
      onReject({ title, verifiedFacts, unverifiedRationale });
    }
    return true;
  }

  function resetSettle() {
    decisionState = 'pending';
    mountedAt = now();
    scheduleSettle();
  }

  if (typeof document !== 'undefined') {
    element = document.createElement('article');
    element.className = 'ck-decision-card';
    element.setAttribute('data-decision-state', decisionState);
    element.setAttribute('data-settled', isSettled() ? 'true' : 'false');

    // Zone 1: Host-verified facts on lifted surface
    const verifiedZone = document.createElement('div');
    verifiedZone.className = 'ck-decision-verified';
    verifiedZone.setAttribute('data-zone', 'verified');

    const head = document.createElement('div');
    head.className = 'ck-decision-head';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'ck-decision-title-group';

    const kicker = document.createElement('span');
    kicker.className = 'ck-decision-kicker';
    kicker.textContent = verifiedTitle;

    const h = document.createElement('h3');
    h.className = 'ck-decision-title';
    h.textContent = title;
    titleGroup.append(kicker, h);

    if (subtitle) {
      const sub = document.createElement('p');
      sub.className = 'ck-decision-subtitle';
      sub.textContent = subtitle;
      titleGroup.appendChild(sub);
    }

    statusBadge = document.createElement('span');
    statusBadge.className = 'badge tnum';
    head.append(titleGroup, statusBadge);
    verifiedZone.appendChild(head);

    if (Array.isArray(verifiedFacts) && verifiedFacts.length) {
      const dl = document.createElement('dl');
      dl.className = 'ck-decision-facts';
      for (const fact of verifiedFacts) {
        const row = document.createElement('div');
        row.className = 'ck-decision-fact';
        const dt = document.createElement('dt');
        dt.textContent = fact.label || '';
        const dd = document.createElement('dd');
        dd.className = 'tnum';
        if (fact.tone) dd.setAttribute('data-tone', fact.tone);
        dd.textContent = String(fact.value ?? '');
        row.append(dt, dd);
        dl.appendChild(row);
      }
      verifiedZone.appendChild(dl);
    }

    // Zone 2: Agent-claimed rationale sunk inside a recessed darker well
    const well = document.createElement('div');
    well.className = 'ck-decision-unverified ck-surface-well';
    well.setAttribute('data-zone', 'unverified');

    const wellHead = document.createElement('div');
    wellHead.className = 'ck-decision-well-head';

    const unverifiedBadge = document.createElement('span');
    unverifiedBadge.className = 'ck-unverified-tag';
    unverifiedBadge.textContent = unverifiedLabel;

    const wellNote = document.createElement('span');
    wellNote.className = 'ck-decision-well-note';
    wellNote.textContent = 'Agent-supplied rationale · inspect facts above first';

    wellHead.append(unverifiedBadge, wellNote);

    const rationaleP = document.createElement('p');
    rationaleP.className = 'ck-decision-rationale';
    rationaleP.textContent = unverifiedRationale;

    well.append(wellHead, rationaleP);

    // Action footer with SettleGuard
    const footer = document.createElement('div');
    footer.className = 'ck-decision-footer';

    guardHint = document.createElement('span');
    guardHint.className = 'ck-decision-guard-hint tnum';

    const actions = document.createElement('div');
    actions.className = 'ck-decision-actions';

    rejectBtn = document.createElement('button');
    rejectBtn.type = 'button';
    rejectBtn.className = 'btn btn-ghost';
    rejectBtn.setAttribute('data-decision-action', 'reject');
    rejectBtn.textContent = rejectLabel;
    rejectBtn.addEventListener('click', reject);

    approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'btn btn-primary ck-decision-approve';
    approveBtn.setAttribute('data-decision-action', 'approve');
    approveBtn.style.setProperty('--ck-settle-ms', `${settleMs}ms`);
    approveBtn.textContent = approveLabel;
    approveBtn.addEventListener('click', (event) => {
      if (!isSettled()) {
        event.preventDefault();
        return;
      }
      approve();
    });

    actions.append(rejectBtn, approveBtn);
    footer.append(guardHint, actions);

    element.append(verifiedZone, well, footer);

    if (container && typeof container.appendChild === 'function') {
      container.appendChild(element);
    }
  }

  scheduleSettle();

  return {
    element,
    getState: () => decisionState,
    isSettled,
    remainingSettleMs,
    approve,
    reject,
    resetSettle,
    destroy() {
      clearSettleTimer();
      if (element && element.parentNode) {
        element.parentNode.removeChild(element);
      }
      element = null;
      approveBtn = null;
      rejectBtn = null;
      statusBadge = null;
      guardHint = null;
    },
  };
}
