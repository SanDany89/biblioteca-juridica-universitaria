/**
 * admin-route.js - Controlador de la ruta dedicada /admin
 * Permite iniciar sesión con Supabase Auth (supabase.auth.signInWithPassword),
 * ver el estado de sesión activa, cerrar sesión (supabase.auth.signOut)
 * y acceder directamente a la gestión de Ubicaciones de Tribunales y al Panel Admin.
 */

import { auth } from './auth.js';
import { db } from './db.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setupToasts() {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  window.showToast = (message, type = 'info') => {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const icon = type === 'success' ? '✅' : type === 'error' ? '❌' : type === 'warning' ? '⚠️' : 'ℹ️';
    toast.innerHTML = `<span>${icon}</span> <div>${escapeHtml(message)}</div>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      toast.style.transition = 'all 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  };
}

function renderLoginView(mainEl) {
  mainEl.innerHTML = `
    <div class="container admin-login-page">
      <div class="admin-login-card">
        <div class="admin-login-card-header">
          <span class="badge badge-admin">🔐 Supabase Auth</span>
          <h1>Acceso de Administración</h1>
          <p>
            Inicia sesión con tu correo y contraseña para administrar las
            <strong>Ubicaciones de Tribunales</strong> y el catálogo de la Biblioteca Jurídica Universitaria ICEP.
          </p>
        </div>

        <form id="route-admin-login-form" class="admin-login-card-body">
          <div class="login-error-msg" id="route-login-error"></div>

          <div class="form-group" style="margin-bottom: 1.15rem;">
            <label for="route-login-email" class="form-label">Correo electrónico <span class="req">*</span></label>
            <input
              type="email"
              id="route-login-email"
              class="form-input"
              placeholder="admin@icep.edu.mx"
              required
              autocomplete="username"
            >
          </div>

          <div class="form-group" style="margin-bottom: 1.4rem;">
            <label for="route-login-password" class="form-label">Contraseña <span class="req">*</span></label>
            <input
              type="password"
              id="route-login-password"
              class="form-input"
              placeholder="••••••••"
              required
              autocomplete="current-password"
            >
          </div>

          <button type="submit" id="route-login-submit" class="btn btn-gold btn-lg" style="width: 100%;">
            <span>🔓 Iniciar Sesión</span>
          </button>
        </form>

        <div class="admin-login-card-footer">
          <a href="../#tribunales" class="admin-back-link">🏛️ Ir a Ubicaciones de Tribunales</a>
          <a href="../#inicio" class="admin-back-link">← Volver al sitio principal</a>
        </div>
      </div>
    </div>
  `;

  const form = document.getElementById('route-admin-login-form');
  const emailInput = document.getElementById('route-login-email');
  setTimeout(() => emailInput?.focus(), 80);

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const email = emailInput?.value.trim() || '';
    const password = document.getElementById('route-login-password')?.value || '';
    const errorEl = document.getElementById('route-login-error');
    const submitBtn = document.getElementById('route-login-submit');

    if (!email || !password) {
      if (errorEl) {
        errorEl.textContent = 'Por favor ingresa tu correo electrónico y contraseña.';
        errorEl.classList.add('visible');
      }
      return;
    }

    try {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>⏳ Iniciando sesión...</span>';
      }
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.remove('visible');
      }

      await auth.login(email, password);
      window.showToast('Sesión administrativa iniciada correctamente.', 'success');
      await renderAuthenticatedView(mainEl);
    } catch (err) {
      console.error('[/admin] Error de autenticación:', err);
      const rawMsg = err?.message || '';
      const friendlyMsg = /invalid login credentials/i.test(rawMsg)
        ? 'Correo electrónico o contraseña incorrectos.'
        : (rawMsg || 'No se pudo iniciar sesión. Verifica tus credenciales.');
      if (errorEl) {
        errorEl.textContent = friendlyMsg;
        errorEl.classList.add('visible');
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>🔓 Iniciar Sesión</span>';
      }
    }
  });
}

async function renderAuthenticatedView(mainEl) {
  const user = auth.getCurrentUser();
  let tribunalesCount = '—';

  try {
    const tribunales = await db.getAllTribunales();
    tribunalesCount = String(tribunales.length);
  } catch (err) {
    console.warn('[/admin] No se pudo obtener conteo de tribunales:', err);
  }

  mainEl.innerHTML = `
    <div class="container admin-login-page">
      <div class="admin-login-card admin-session-card">
        <div class="admin-login-card-header">
          <span class="badge badge-approved">🟢 Sesión Activa en Supabase</span>
          <h1>Panel de Administración</h1>
          <p>
            Conectado como <strong>${escapeHtml(user?.email || 'Administrador')}</strong>.
            Los controles de edición y gestión ya están habilitados en todo el sitio.
          </p>
        </div>

        <div class="admin-login-card-body">
          <div class="admin-route-stats-strip">
            <div class="admin-route-stat">
              <span class="admin-route-stat-num">${escapeHtml(tribunalesCount)}</span>
              <span class="admin-route-stat-label">Tribunales publicados</span>
            </div>
            <div class="admin-route-stat">
              <span class="admin-route-stat-num">⚖️</span>
              <span class="admin-route-stat-label">Modo Administrador activo</span>
            </div>
          </div>

          <div class="admin-route-actions-list">
            <a href="../#tribunales" class="btn btn-gold btn-lg" style="width: 100%;">
              <span>🏛️ Gestionar Ubicaciones de Tribunales</span>
            </a>

            <a href="../#admin" class="btn btn-primary" style="width: 100%;">
              <span>📋 Abrir Panel General de la Biblioteca</span>
            </a>

            <a href="../#inicio" class="btn btn-secondary" style="width: 100%;">
              <span>📚 Ver Sitio Principal (con sesión activa)</span>
            </a>
          </div>

          <div class="admin-route-logout-zone">
            <button type="button" id="btn-admin-route-logout" class="btn btn-danger" style="width: 100%;">
              <span>🚪 Cerrar sesión</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-admin-route-logout')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-admin-route-logout');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>⏳ Cerrando sesión...</span>';
    }
    await auth.logout();
    window.showToast('Sesión cerrada correctamente.', 'info');
    renderLoginView(mainEl);
  });
}

async function initAdminRoute() {
  setupToasts();
  const mainEl = document.getElementById('admin-route-main');
  if (!mainEl) return;

  await auth.ready;

  if (auth.isAdmin()) {
    await renderAuthenticatedView(mainEl);
  } else {
    renderLoginView(mainEl);
  }
}

document.addEventListener('DOMContentLoaded', initAdminRoute);
