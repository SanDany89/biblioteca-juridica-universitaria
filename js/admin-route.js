/**
 * admin-route.js - Controlador de la ruta dedicada /admin
 * Permite iniciar sesión con Supabase Auth (supabase.auth.signInWithPassword),
 * revisar/aprobar/rechazar aportes estudiantiles pendientes provenientes de "PDFs Alumnos",
 * administrar las Ubicaciones de Tribunales (Juzgados, Tribunales, Dependencias)
 * y cerrar sesión (supabase.auth.signOut).
 */

import { auth } from './auth.js';
import { db } from './db.js';
import { TribunalesManager } from './tribunales.js';
import { StudentContributionManager } from './student-contributions.js';
import { DocumentViewer } from './pdf-viewer.js';
import { AdminManager } from './admin.js';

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
  TribunalesManager.unmountAdminModals();
  StudentContributionManager.unmountAdminRejectModal();

  mainEl.innerHTML = `
    <div class="container admin-login-page">
      <div class="admin-login-card">
        <div class="admin-login-card-header">
          <span class="badge badge-admin">🔐 Supabase Auth</span>
          <h1>Acceso de Administración</h1>
          <p>
            Inicia sesión con tu correo y contraseña para moderar los aportes de
            <strong>PDFs Alumnos</strong> y administrar las <strong>Ubicaciones de Tribunales</strong>.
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
  let pendingCount = '0';

  const [tribunalesRes, docsRes, subjectsRes] = await Promise.allSettled([
    db.getAllTribunales(),
    db.getAllDocuments(),
    db.getAllSubjects()
  ]);

  const tribunales = tribunalesRes.status === 'fulfilled' ? tribunalesRes.value : [];
  const allDocs = docsRes.status === 'fulfilled' ? docsRes.value : [];
  const subjects = subjectsRes.status === 'fulfilled' ? subjectsRes.value : [];
  const pendingDocs = allDocs.filter(d => db.isPendingDocument(d));

  tribunalesCount = String(tribunales.length);
  pendingCount = String(pendingDocs.length);

  mainEl.innerHTML = `
    <div class="container admin-route-dashboard">
      <!-- Tarjeta de Sesión Activa y Accesos -->
      <div class="admin-route-top-card">
        <div class="admin-route-top-info">
          <span class="badge badge-approved">🟢 Sesión Activa en Supabase</span>
          <h1>Panel de Administración</h1>
          <p>
            Conectado como <strong>${escapeHtml(user?.email || 'Administrador')}</strong>.
            Revisa aportes pendientes de <strong>PDFs Alumnos</strong> y administra las ubicaciones de <strong>Tribunales</strong>.
          </p>
        </div>

        <div class="admin-route-top-actions">
          <div class="admin-route-mini-stats-row">
            <div class="admin-route-mini-stat">
              <span class="admin-route-stat-num" id="admin-route-pending-count">${escapeHtml(pendingCount)}</span>
              <span class="admin-route-stat-label">Aportes pendientes</span>
            </div>
            <div class="admin-route-mini-stat">
              <span class="admin-route-stat-num" id="admin-route-tribunales-count">${escapeHtml(tribunalesCount)}</span>
              <span class="admin-route-stat-label">Tribunales</span>
            </div>
          </div>
          <div class="admin-route-top-buttons">
            <a href="../#estudiantes" class="btn btn-secondary btn-sm">🎓 Ver PDFs Alumnos</a>
            <a href="../#tribunales" class="btn btn-gold btn-sm">🏛️ Ver #tribunales</a>
            <a href="../#admin" class="btn btn-primary btn-sm">📋 Panel General</a>
            <button type="button" id="btn-admin-route-logout" class="btn btn-danger btn-sm">
              <span>🚪 Cerrar sesión</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Revisión de Aportes Pendientes de Alumnos (PDFs Alumnos) -->
      <div id="admin-route-pending-review"></div>

      <!-- Gestión Completa de Tribunales dentro de /admin -->
      <div id="admin-route-tribunales-manager"></div>
    </div>
  `;

  document.getElementById('btn-admin-route-logout')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-admin-route-logout');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>⏳ Cerrando sesión...</span>';
    }
    TribunalesManager.unmountAdminModals();
    StudentContributionManager.unmountAdminRejectModal();
    await auth.logout();
    window.showToast('Sesión cerrada correctamente.', 'info');
    renderLoginView(mainEl);
  });

  // Montar panel de revisión de aportes pendientes
  const pendingReviewContainer = document.getElementById('admin-route-pending-review');
  if (pendingReviewContainer) {
    await StudentContributionManager.renderAdminReviewPanel(pendingReviewContainer, {
      docs: allDocs,
      subjects: subjects,
      onMutated: (remainingPending) => {
        const countEl = document.getElementById('admin-route-pending-count');
        if (countEl && Array.isArray(remainingPending)) {
          countEl.textContent = String(remainingPending.length);
        }
      }
    });
  }

  // Montar gestor de tribunales
  const managerContainer = document.getElementById('admin-route-tribunales-manager');
  if (managerContainer) {
    await TribunalesManager.renderAdminManager(managerContainer, {
      onMutated: (rows) => {
        const countEl = document.getElementById('admin-route-tribunales-count');
        if (countEl && Array.isArray(rows)) {
          countEl.textContent = String(rows.length);
        }
      }
    });
  }
}

async function initAdminRoute() {
  setupToasts();
  DocumentViewer.init();
  AdminManager.init();
  TribunalesManager.init();
  StudentContributionManager.init();

  // Refrescar cola de pendientes en /admin cuando se edita un documento desde AdminManager
  window.addEventListener('databaseChanged', async (e) => {
    if (!auth.isAdmin()) return;
    if (e?.detail?.table && e.detail.table !== 'documentos') return;
    const host = document.getElementById('admin-route-pending-review');
    if (host) {
      await StudentContributionManager.renderAdminReviewPanel(host, {
        onMutated: (remainingPending) => {
          const countEl = document.getElementById('admin-route-pending-count');
          if (countEl && Array.isArray(remainingPending)) {
            countEl.textContent = String(remainingPending.length);
          }
        }
      });
      const countEl = document.getElementById('admin-route-pending-count');
      if (countEl) {
        countEl.textContent = String(StudentContributionManager.state.pendingDocs.length);
      }
    }
  });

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
