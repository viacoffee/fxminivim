const DEFAULTS = {
  fTextColor: '#000000',
  fBackgroundColor: '#ffe066',
  FCTextColor: '#000000',
  FBackgroundColor: '#8ecae6',
};
const form = document.querySelector('#settings');

browser.storage.local.get(DEFAULTS).then((settings) => {
  for (const [name, value] of Object.entries(settings)) {
    if (form.elements[name]) form.elements[name].value = value;
  }
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const settings = Object.fromEntries(
    Object.keys(DEFAULTS).map((name) => [name, form.elements[name].value]),
  );
  browser.storage.local.set(settings).then(() => {
    document.querySelector('#status').textContent = ' Saved';
  });
});
