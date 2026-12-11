(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./outline.js'));
  else (root.ChatOutline = root.ChatOutline || {}).alignment = factory(root.ChatOutline.outline);
})(globalThis, function (outline) {
  'use strict';

  const { normalizeForMatch, normalizedMatch } = outline;

  /**
   * Maps prompts rendered on the page (in document order) to turn indices.
   * Prompts with exactly one match anchor the alignment; duplicates such as
   * "继续" are placed in order relative to those anchors. Returns -1 for
   * prompts that cannot be placed.
   */
  function alignAnchors(turnTexts, mountedTexts, knownIndices = []) {
    const turnKeys = turnTexts.map(normalizeForMatch);
    const candidates = mountedTexts.map((text, i) => {
      if (knownIndices[i] >= 0) return [knownIndices[i]];
      const key = normalizeForMatch(text);
      const found = [];
      turnKeys.forEach((turnKey, i) => {
        if (normalizedMatch(turnKey, key)) found.push(i);
      });
      return found;
    });
    const result = candidates.map(() => -1);

    let last = -1;
    candidates.forEach((c, i) => {
      if (c.length === 1 && c[0] > last) {
        result[i] = c[0];
        last = c[0];
      }
    });

    const firstAnchor = result.findIndex((v) => v >= 0);
    if (firstAnchor > 0) {
      let next = result[firstAnchor];
      for (let i = firstAnchor - 1; i >= 0; i--) {
        const c = candidates[i].filter((v) => v < next).pop();
        if (c !== undefined) {
          result[i] = c;
          next = c;
        }
      }
    }

    let prev = -1;
    for (let i = Math.max(firstAnchor, 0); i < result.length; i++) {
      if (result[i] >= 0) {
        prev = result[i];
        continue;
      }
      let upper = Infinity;
      for (let k = i + 1; k < result.length; k++) {
        if (result[k] >= 0) {
          upper = result[k];
          break;
        }
      }
      const c = candidates[i].find((v) => v > prev && v < upper);
      if (c !== undefined) {
        result[i] = c;
        prev = c;
      }
    }
    return result;
  }

  /**
   * Links outline ids to mounted page elements.
   * entries (document order): { type: 'user', el, text, id?, ids? },
   * { type: 'reply', el, id?, ids? } and { type: 'heading', el, text, level }.
   * Message ids (turn.ids) give exact matches; text alignment is the fallback.
   */
  function mapSnapshot(turns, entries) {
    const elements = new Map();
    const anchors = [];
    const turnOfId = new Map();
    turns.forEach((t, i) => (t.ids || []).forEach((id) => turnOfId.set(id, i)));
    const idTurn = (entry) => {
      const id = (entry.ids || [entry.id]).find((v) => v && turnOfId.has(v));
      return id ? turnOfId.get(id) : -1;
    };

    const users = entries.filter((e) => e.type === 'user');
    const indices = alignAnchors(
      turns.map((t) => t.prompt || ''),
      users.map((e) => e.text),
      users.map(idTurn),
    );
    const userIndex = new Map(users.map((e, i) => [e, indices[i]]));

    const firstKnown = entries
      .map((e) => (e.type === 'user' ? userIndex.get(e) : e.type === 'reply' ? idTurn(e) : -1))
      .find((v) => v >= 0);
    let turn = firstKnown === undefined ? -1 : firstKnown - 1;
    let pointer = 0;
    const anchoredTurns = new Set();

    for (const entry of entries) {
      if (entry.type === 'user') {
        const k = userIndex.get(entry);
        turn = k >= 0 ? k : -2;
        pointer = 0;
        if (k >= 0) {
          elements.set(`p:${k}`, entry.el);
          anchors.push({ turnIndex: k, el: entry.el });
          anchoredTurns.add(k);
        }
        continue;
      }
      if (entry.type === 'reply') {
        const k = idTurn(entry);
        if (k >= 0 && k !== turn) {
          turn = k;
          pointer = 0;
        }
        if (k >= 0 && !anchoredTurns.has(k)) {
          anchors.push({ turnIndex: k, el: entry.el });
          anchoredTurns.add(k);
        }
        continue;
      }
      const key = normalizeForMatch(entry.text);
      if (turn >= 0) {
        const headings = turns[turn].headings || [];
        for (let j = pointer; j < headings.length; j++) {
          if (normalizedMatch(normalizeForMatch(headings[j].text), key)) {
            elements.set(`h:${turn}:${j}`, entry.el);
            pointer = j + 1;
            break;
          }
        }
      } else if (turn === -1 && firstKnown === undefined) {
        const hits = [];
        turns.forEach((t, ti) =>
          (t.headings || []).forEach((h, hj) => {
            if (normalizedMatch(normalizeForMatch(h.text), key)) hits.push(`h:${ti}:${hj}`);
          }),
        );
        if (hits.length === 1 && !elements.has(hits[0])) elements.set(hits[0], entry.el);
      }
    }
    return { elements, anchors };
  }

  function turnsFromSnapshot(entries) {
    const turns = [];
    for (const entry of entries) {
      const last = turns[turns.length - 1];
      if (entry.type === 'user') turns.push({ prompt: entry.text, ids: entry.id ? [entry.id] : [], headings: [] });
      else if (!last) continue;
      else if (entry.type === 'reply') {
        if (entry.id) last.ids.push(entry.id);
      } else last.headings.push({ level: entry.level, text: entry.text });
    }
    return turns;
  }

  /**
   * Estimates where turn `target` (fractional values point inside a reply)
   * sits in the scroll container, based on mounted anchors [{ index, top }].
   */
  function estimateScrollTop(target, anchors, totalTurns, scrollHeight) {
    const clamp = (v) => Math.max(0, Math.min(scrollHeight, Math.round(v)));
    const sorted = [...anchors].sort((a, b) => a.index - b.index);
    if (!sorted.length) return clamp((scrollHeight * target) / Math.max(1, totalTurns));

    let lower = null;
    let upper = null;
    for (const a of sorted) {
      if (a.index <= target) lower = a;
      if (a.index >= target && !upper) upper = a;
    }
    if (lower && upper) {
      if (upper.index === lower.index) return clamp(lower.top);
      return clamp(lower.top + ((upper.top - lower.top) * (target - lower.index)) / (upper.index - lower.index));
    }

    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    let perTurn;
    if (last.index > first.index) perTurn = (last.top - first.top) / (last.index - first.index);
    else if (first.index > 0) perTurn = first.top / first.index;
    else perTurn = (scrollHeight - first.top) / Math.max(1, totalTurns - first.index);

    if (upper) return clamp(upper.top - (upper.index - target) * perTurn);
    return clamp(lower.top + (target - lower.index) * perTurn);
  }

  /**
   * Next scroll fraction (0..1) for a target turn outside the mounted window.
   * `above` / `below` are the nearest observed positions { f, index } whose
   * mounted turns lie before / after the target. Unmounted turns only have
   * estimated heights, so pixel extrapolation overshoots; interpolating by
   * turn index between the bounds converges, and the result stays strictly
   * inside observed bounds. The page edges (f 0 / 1) are reachable so that
   * hitting them can trigger loading of more history.
   */
  function bracketFraction(target, above, below) {
    const span = below.f - above.f;
    const share = (target - above.index) / Math.max(1e-6, below.index - above.index);
    const margin = span * 0.1;
    const low = above.f > 0 ? above.f + margin : 0;
    const high = below.f < 1 ? below.f - margin : 1;
    return Math.min(high, Math.max(low, above.f + span * share));
  }

  return { alignAnchors, mapSnapshot, turnsFromSnapshot, estimateScrollTop, bracketFraction };
});
