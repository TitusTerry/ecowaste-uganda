let deferredInstallPrompt;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/service-worker.js'));
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  const installButton = document.getElementById('installAppBtn');
  if (installButton) installButton.hidden = false;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  const installButton = document.getElementById('installAppBtn');
  if (installButton) installButton.hidden = true;
});

document.addEventListener('click', async event => {
  if (event.target.id !== 'installAppBtn' || !deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  event.target.hidden = true;
});
