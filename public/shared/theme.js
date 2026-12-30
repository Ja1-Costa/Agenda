// Aparência: claro, escuro ou automático (segue o aparelho). Escolha individual: fica só neste navegador e neste aplicativo.
// Script comum e bloqueante, de propósito: roda antes da primeira pintura, para a tela nunca piscar no tema errado.
(() => {
  const KEY = `agenda.aparencia.${location.pathname.startsWith('/admin') ? 'gestao' : 'agendamento'}`, system = matchMedia('(prefers-color-scheme: dark)');
  const get = () => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; } };
  const apply = () => {
    const choice = get(), theme = choice === 'auto' ? (system.matches ? 'dark' : 'light') : choice;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#141012' : '#ffffff'); // barra do navegador
    document.querySelectorAll('[data-set-theme]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.setTheme === choice));
  };
  const effective = () => document.documentElement.dataset.theme;
  const set = (v) => { try { if (v === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch { /* sem armazenamento: vale até recarregar */ } apply(); };
  apply();
  system.addEventListener('change', apply);
  addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) apply(); }); // outra aba mudou
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-set-theme]'); if (b) set(b.dataset.setTheme); else if (e.target.closest('[data-toggle-theme]')) set(effective() === 'dark' ? 'light' : 'dark'); });
  window.agendaTheme = { get, set };
})();
