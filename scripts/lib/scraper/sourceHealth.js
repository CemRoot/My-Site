/**
 * Source health assessment (pure, no I/O).
 *
 * The 2026-12 NuvemMag outage ran for days as "successful" 0-save runs because
 * nothing compared the run's numbers against what a healthy run looks like.
 * This module turns a run's extraction/discovery counts into a verdict the
 * run report and Telegram message can surface:
 *
 *   ok             — numbers look normal
 *   degraded       — partial breakage (some selectors/categories/dates failing)
 *   layout_changed — the source markup almost certainly changed; scraping is broken
 *
 * Inputs are plain counts so the rules are unit-testable without a scraper.
 */

export const SOURCE_HEALTH_STATUS = Object.freeze({
  OK: 'ok',
  DEGRADED: 'degraded',
  LAYOUT_CHANGED: 'layout_changed',
});

/** Fewer detail attempts than this are too few to call a layout change on failure ratio alone. */
export const MIN_DETAIL_ATTEMPTS_FOR_LAYOUT_CHANGE = 3;
/** Detail failure ratio at/above which (with enough attempts) the layout is considered changed. */
export const LAYOUT_CHANGED_FAILURE_RATIO = 0.8;
/** Detail failure ratio at/above which the source is considered degraded. */
export const DEGRADED_FAILURE_RATIO = 0.3;
/** Share of discovered candidates without a listing date at/above which dating is considered broken. */
export const DEGRADED_UNDATED_RATIO = 0.9;
/** selectorUsed values starting with this mean no known content selector matched. */
export const FALLBACK_SELECTOR_PREFIX = 'fallback';

export function isFallbackSelector(selectorUsed) {
  return typeof selectorUsed === 'string' && selectorUsed.startsWith(FALLBACK_SELECTOR_PREFIX);
}

function toCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function ratio(part, whole) {
  return whole > 0 ? part / whole : 0;
}

function formatPercent(value) {
  return `${Math.round(value * 100)}%`;
}

/**
 * @param {object} input
 * @param {number} [input.detailAttempts]       detail-page extractions attempted (network scrapes, not prefetched reuse)
 * @param {number} [input.detailFailures]       extractions that returned null (content not found)
 * @param {number} [input.fallbackSelectorUses] successful extractions that only matched the generic fallback selector
 * @param {number|null} [input.discoveredCandidates] raw listing candidates across all categories; null = discovery not run (replay/force modes)
 * @param {string[]} [input.emptyCategories]    categories whose listing yielded 0 candidates
 * @param {number} [input.candidates]           unique candidates that went through date partitioning
 * @param {number} [input.undatedCandidates]    of those, candidates with no usable listing date
 * @returns {{ status: 'ok'|'degraded'|'layout_changed', reasons: Array<{code: string, message: string}>, stats: object }}
 */
export function assessSourceHealth(input = {}) {
  const detailAttempts = toCount(input.detailAttempts);
  const detailFailures = Math.min(toCount(input.detailFailures), detailAttempts);
  const fallbackSelectorUses = toCount(input.fallbackSelectorUses);
  const discoveryRan = input.discoveredCandidates !== null && input.discoveredCandidates !== undefined;
  const discoveredCandidates = toCount(input.discoveredCandidates);
  const emptyCategories = Array.isArray(input.emptyCategories) ? input.emptyCategories.filter(Boolean) : [];
  const candidates = toCount(input.candidates);
  const undatedCandidates = Math.min(toCount(input.undatedCandidates), candidates);

  const failureRatio = ratio(detailFailures, detailAttempts);
  const undatedRatio = ratio(undatedCandidates, candidates);

  const layoutReasons = [];
  const degradedReasons = [];

  if (discoveryRan && discoveredCandidates === 0) {
    layoutReasons.push({
      code: 'NO_CANDIDATES_DISCOVERED',
      message: 'No article candidates found in any category listing',
    });
  } else if (discoveryRan && emptyCategories.length > 0) {
    degradedReasons.push({
      code: 'EMPTY_CATEGORIES',
      message: `No candidates in ${emptyCategories.length} categor${emptyCategories.length === 1 ? 'y' : 'ies'}: ${emptyCategories.join(', ')}`,
    });
  }

  const failureSummary = `${detailFailures}/${detailAttempts} detail extractions found no content (${formatPercent(failureRatio)})`;
  if (detailAttempts >= MIN_DETAIL_ATTEMPTS_FOR_LAYOUT_CHANGE && failureRatio >= LAYOUT_CHANGED_FAILURE_RATIO) {
    layoutReasons.push({ code: 'DETAIL_EXTRACTION_FAILING', message: failureSummary });
  } else if (detailAttempts > 0 && failureRatio >= DEGRADED_FAILURE_RATIO) {
    degradedReasons.push({ code: 'DETAIL_EXTRACTION_FAILURES', message: failureSummary });
  }

  if (fallbackSelectorUses > 0) {
    degradedReasons.push({
      code: 'FALLBACK_SELECTOR_USED',
      message: `${fallbackSelectorUses} article(s) extracted only via the generic fallback selector`,
    });
  }

  if (candidates > 0 && undatedRatio >= DEGRADED_UNDATED_RATIO) {
    degradedReasons.push({
      code: 'CANDIDATES_UNDATED',
      message: `${undatedCandidates}/${candidates} listing candidates have no date (${formatPercent(undatedRatio)})`,
    });
  }

  const status = layoutReasons.length > 0
    ? SOURCE_HEALTH_STATUS.LAYOUT_CHANGED
    : degradedReasons.length > 0
      ? SOURCE_HEALTH_STATUS.DEGRADED
      : SOURCE_HEALTH_STATUS.OK;

  return {
    status,
    reasons: [...layoutReasons, ...degradedReasons],
    stats: {
      detailAttempts,
      detailFailures,
      failureRatio,
      fallbackSelectorUses,
      discoveredCandidates: discoveryRan ? discoveredCandidates : null,
      emptyCategories,
      candidates,
      undatedCandidates,
      undatedRatio,
    },
  };
}
