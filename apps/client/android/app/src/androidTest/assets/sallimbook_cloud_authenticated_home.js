// Test-APK-only predicate for a newly created v2 household with no domain records.
(() => {
  const main = document.querySelector('#main-content');
  if (location.pathname !== '/' || !main) return false;
  if (main.querySelector('a[href="/login"]')) return false;
  const text = main.textContent || '';
  const hasHoldings = text.includes('우리 집 순자산');
  const hasMargin = text.includes('월간 예상 수입·지출');
  const hasToday = text.includes('오늘 챙길 일');
  const hasError = Boolean(main.querySelector('[role="alert"]'));
  return hasHoldings && hasMargin && hasToday && !hasError;
})();
