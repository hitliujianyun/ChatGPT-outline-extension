(function (root) {
  'use strict';

  const ns = (root.ChatOutline = root.ChatOutline || {});
  const { mapSnapshot, estimateScrollTop, bracketFraction } = ns.alignment;

  const MAX_ATTEMPTS = 20;
  const JUMP_BUDGET_MS = 40000;
  const HISTORY_WAIT_MS = 2000;
  const PROGRESS_DELAY_MS = 1000;
  // Smallest height ChatGPT reserves for an unmounted turn; fewer pixels than
  // this per missing turn means those turns are not loaded at all.
  const MIN_TURN_PX = 100;
  const WALK_STEP = 0.8;
  const TOP_OFFSET = 80;
  const ACTIVE_LINE = 120;
  const SETTLE_TOLERANCE = 6;
  const FLASH_CLASS = 'chat-outline-flash';
  const CANCEL_EVENTS = ['wheel', 'touchstart', 'keydown'];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  function waitForDomSettle(quietMs, maxMs) {
    return new Promise((resolve) => {
      let quietTimer = setTimeout(done, quietMs);
      const maxTimer = setTimeout(done, maxMs);
      const observer = new MutationObserver(() => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(done, quietMs);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      function done() {
        observer.disconnect();
        clearTimeout(quietTimer);
        clearTimeout(maxTimer);
        resolve();
      }
    });
  }

  /** Resolves true as soon as the container grows (older turns rendered above), false on timeout. */
  async function waitForGrowth(container, height, maxMs) {
    const end = performance.now() + maxMs;
    while (performance.now() < end) {
      await nextFrame();
      if (container.scrollHeight !== height) {
        await nextFrame();
        return true;
      }
    }
    return false;
  }

  function isRoot(container) {
    return container === document.scrollingElement || container === document.documentElement;
  }

  function containerTop(container) {
    return isRoot(container) ? 0 : container.getBoundingClientRect().top;
  }

  function offsetWithin(container, el) {
    return el.getBoundingClientRect().top - containerTop(container) + container.scrollTop;
  }

  /** Pages may set `scroll-behavior: smooth`; always jump instantly. */
  function scrollContainerTo(container, top) {
    container.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
  }

  /** Set localStorage.chatOutlineDebug = '1' to record jump attempts in <html data-chat-outline-trace>. */
  function trace(entry) {
    try {
      if (localStorage.getItem('chatOutlineDebug') !== '1') return;
      const html = document.documentElement;
      const log = JSON.parse(html.dataset.chatOutlineTrace || '[]');
      log.push(entry);
      html.dataset.chatOutlineTrace = JSON.stringify(log.slice(-80));
    } catch (_) {
      // Tracing is best effort.
    }
  }

  function flash(el) {
    el.classList.remove(FLASH_CLASS);
    void el.offsetWidth;
    el.classList.add(FLASH_CLASS);
    setTimeout(() => el.classList.remove(FLASH_CLASS), 1600);
  }

  class Navigator {
    constructor(site) {
      this.site = site;
      this.turns = [];
      this.jumpToken = 0;
      this.jumping = false;
      const cancel = (event) => {
        if (!this.jumping || !event.isTrusted) return;
        if (event.composedPath().some((node) => node && node.id === 'chat-outline-host')) return;
        this.jumpToken++;
        this.jumping = false;
      };
      CANCEL_EVENTS.forEach((type) => window.addEventListener(type, cancel, { capture: true, passive: true }));
    }

    scrollTo(container, top) {
      if (this.site.releaseScrollLock) this.site.releaseScrollLock();
      scrollContainerTo(container, top);
    }

    setTurns(turns) {
      this.turns = turns;
    }

    map() {
      return mapSnapshot(this.turns, this.site.snapshot());
    }

    /** Aligns `el` below the top edge, re-correcting while late content shifts the layout. */
    async settleOn(el, token) {
      const container = this.site.getScrollContainer(el);
      let stable = 0;
      for (let i = 0; i < 12 && stable < 3; i++) {
        if (token !== this.jumpToken || !el.isConnected) return;
        const delta = el.getBoundingClientRect().top - containerTop(container) - TOP_OFFSET;
        const before = container.scrollTop;
        if (Math.abs(delta) > SETTLE_TOLERANCE) this.scrollTo(container, before + delta);
        stable = Math.abs(delta) <= SETTLE_TOLERANCE || container.scrollTop === before ? stable + 1 : 0;
        await nextFrame();
        await sleep(40);
      }
    }

    /**
     * Scrolls to an outline item, mounting virtualized turns along the way.
     * `onProgress(text)` is called while a slow jump waits for older history.
     */
    async jumpTo(item, onProgress) {
      const token = ++this.jumpToken;
      this.jumping = true;
      const started = performance.now();
      try {
        const target = item.kind === 'heading'
          ? item.turnIndex + (item.headingIndex + 1) / (item.headingCount + 1)
          : item.turnIndex;
        let stuck = 0;
        let fallback = null;
        let attempt = 0;
        let lastDesired = null;
        let walking = false;
        let above = { f: 0, index: 0 };
        let below = { f: 1, index: this.turns.length };
        const deadline = performance.now() + JUMP_BUDGET_MS;

        while (attempt < MAX_ATTEMPTS && performance.now() < deadline) {
          if (token !== this.jumpToken) return false;
          const { elements, anchors } = this.map();
          const el = elements.get(item.id);
          if (el) {
            trace({ attempt, found: item.id });
            await this.settleOn(el, token);
            if (token === this.jumpToken) flash(el);
            return true;
          }
          const promptEl = elements.get(`p:${item.turnIndex}`);
          if (promptEl) fallback = promptEl;

          const container = this.site.getScrollContainer(anchors.length ? anchors[0].el : null);
          const positions = anchors.map((a) => ({ index: a.turnIndex, top: offsetWithin(container, a.el) }));
          const height = container.scrollHeight;
          const view = container.clientHeight;
          const st = container.scrollTop;
          const maxScroll = height - view;
          const clamp = (v) => Math.max(0, Math.min(maxScroll, v));
          const minIndex = positions.reduce((m, p) => Math.min(m, p.index), Infinity);
          const maxIndex = positions.reduce((m, p) => Math.max(m, p.index), -1);
          const turn = item.turnIndex;
          const slow = onProgress && performance.now() - started > PROGRESS_DELAY_MS;

          // ChatGPT keeps only a window of turns and loads more when the edge is
          // reached; when the missing turns cannot fit between the mounted ones
          // and the edge, go there and wait without spending attempts.
          const firstTop = positions.reduce((m, p) => Math.min(m, p.top), Infinity);
          const lastTop = positions.reduce((m, p) => Math.max(m, p.top), -Infinity);
          const pullTop = turn < minIndex && (st <= 1 || firstTop < (minIndex - turn) * MIN_TURN_PX);
          const pullBottom = turn > maxIndex && positions.length > 0
            && (st >= maxScroll - 1 || height - lastTop < (turn - maxIndex) * MIN_TURN_PX);
          if (pullTop || pullBottom) {
            trace({ attempt, loading: pullTop ? 'older' : 'newer', minIndex, maxIndex, st: Math.round(st), sh: height });
            if (slow) onProgress(pullTop ? `正在加载更早的消息，已到第 ${minIndex + 1} 问…` : '正在加载后续消息…');
            this.scrollTo(container, pullTop ? 0 : maxScroll);
            lastDesired = null;
            if (await waitForGrowth(container, height, HISTORY_WAIT_MS)) {
              stuck = 0;
              above = { f: 0, index: 0 };
              below = { f: 1, index: this.turns.length };
              continue;
            }
            if (++stuck > 3) break;
            attempt++;
            continue;
          }
          if (slow) onProgress('正在定位…');

          // ChatGPT sometimes pulls a long jump back to the turns it already
          // had mounted, but it follows short user-sized scrolls; once that
          // happens, walk towards the target a screen at a time.
          if (lastDesired !== null && Math.abs(st - lastDesired) > view / 2) walking = true;
          if (walking && positions.length && (turn < minIndex || turn > maxIndex)) {
            const next = clamp(st + (turn > maxIndex ? WALK_STEP : -WALK_STEP) * view);
            trace({ walk: Math.round(st), to: Math.round(next), sh: height, minIndex, maxIndex });
            if (Math.abs(next - st) < 2) {
              if (++stuck > 3) break;
              await waitForDomSettle(400, 1500);
              continue;
            }
            lastDesired = null;
            this.scrollTo(container, next);
            await waitForDomSettle(150, 500);
            continue;
          }
          attempt++;

          let desired;
          if (positions.length && (turn < minIndex || turn > maxIndex)) {
            const here = { f: (st + view / 2) / height, index: (minIndex + maxIndex + 1) / 2 };
            if (turn < minIndex) {
              below = here;
              if (above.f >= below.f) above = { f: 0, index: 0 };
            } else {
              above = here;
              if (below.f <= above.f) below = { f: 1, index: this.turns.length };
            }
            desired = clamp(bracketFraction(target, above, below) * height - view / 2);
          } else {
            desired = clamp(estimateScrollTop(target, positions, this.turns.length, height) - view * 0.25);
          }

          // ChatGPT snaps back from the very bottom of its window instead of
          // mounting the last turns there.
          desired = Math.min(desired, Math.max(0, maxScroll - view / 2));
          if (Math.abs(st - desired) < 24) {
            const forward = Boolean(promptEl) || target > maxIndex;
            desired = clamp(container.scrollTop + (forward ? 0.6 : -0.6) * container.clientHeight);
            if (Math.abs(container.scrollTop - desired) < 2) {
              if (++stuck > 3) break;
              await waitForDomSettle(400, 1500);
              continue;
            }
          }
          trace({
            attempt,
            target,
            st: Math.round(container.scrollTop),
            sh: container.scrollHeight,
            desired: Math.round(desired),
            anchors: positions.map((p) => `${p.index}@${Math.round(p.top)}`).join(' '),
            mapped: elements.size,
          });
          lastDesired = desired;
          this.scrollTo(container, desired);
          await waitForDomSettle(200, 1000);
        }

        trace({ gaveUp: item.id, fallback: Boolean(fallback) });
        if (token === this.jumpToken && fallback && fallback.isConnected) {
          await this.settleOn(fallback, token);
          flash(fallback);
        }
        return false;
      } finally {
        if (token === this.jumpToken) this.jumping = false;
      }
    }

    /** Id of the outline item at the top of the reading area, or null. */
    activeId() {
      const { elements } = this.map();
      let candidate = null;
      let line = null;
      for (const [id, el] of elements) {
        if (line === null) line = containerTop(this.site.getScrollContainer(el)) + ACTIVE_LINE;
        if (el.getBoundingClientRect().top <= line) candidate = id;
        else break;
      }
      return candidate;
    }
  }

  ns.Navigator = Navigator;
})(globalThis);
