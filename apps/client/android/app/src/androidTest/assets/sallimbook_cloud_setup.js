// Test-APK only. Follow the signed-out React UI and open its native form only on request.
(open) => {
  if (location.pathname === '/login' && !open) {
    const start = document.querySelector('a[href="/onboarding"]');
    if (start?.getClientRects().length) start.click();
    return false;
  }
  if (location.pathname !== '/onboarding') return false;
  const button = Array.from(document.querySelectorAll('button')).find(
    item => item.textContent.trim() === '가계 시작하기',
  );
  if (!button || button.disabled || !button.getClientRects().length) return false;
  if (open) button.click();
  return true;
}
