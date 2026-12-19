// Test-APK only. A signed-out view or a failed dashboard must not pass.
(() => {
  const main = document.querySelector('main');
  if (location.pathname !== '/' || !main) return false;
  if (main.querySelector('a[href="/login"], [role="alert"]')) return false;
  const text = main.textContent || '';
  return ['우리 집 순자산', '현재 예상 수입', '지출 계획 & 여유', '오늘 챙길 일', '우리 집 최근 활동']
    .every(label => text.includes(label));
})();
