// Fixed flags only. Never return DOM text, HTML, URLs, form values, or API data.
(() => {
  const main = document.querySelector('main');
  const text = main?.textContent || '';
  return [
    location.pathname === '/', !!main, text.includes('우리 집 순자산'),
    text.includes('현재 예상 수입'), location.pathname === '/login',
    !!document.querySelector('[role="alert"]'), location.pathname === '/onboarding',
    text.includes('지출 계획 & 여유'), text.includes('오늘 챙길 일'),
    text.includes('우리 집 최근 활동')
  ].map(flag => flag ? '1' : '0').join('');
})();
