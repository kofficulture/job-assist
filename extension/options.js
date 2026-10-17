const inputs = document.querySelectorAll('input[name="plan"]');

chrome.storage.local.get('jdPlan', (data) => {
  const plan = data.jdPlan === 'pro' ? 'pro' : 'free';
  inputs.forEach((input) => {
    input.checked = input.value === plan;
  });
});

inputs.forEach((input) => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    chrome.storage.local.set({ jdPlan: input.value });
  });
});
