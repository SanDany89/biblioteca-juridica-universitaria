/**
 * tribunales.js - Módulo de Ubicaciones de Tribunales
 * Conectado a la tabla 'tribunales' de Supabase (sin depender del catálogo de materias académicas).
 * - Vista pública (#tribunales): barra de filtros propia e independiente
 *   ("Todos", "Juzgados", "Tribunales", "Dependencias"), sin barra de búsqueda,
 *   tarjetas responsivas con iframe de Google Maps y botón de ruta.
 * - Vista admin (solo con sesión activa en Supabase Auth): botón "+ Agregar tribunal",
 *   botones "Editar" y "Quitar" en cada tarjeta, extracción inteligente de URL desde <iframe>,
 *   y panel reutilizable de gestión de tribunales para /admin y #admin.
 */

import { db } from './db.js';
import { auth } from './auth.js';

export const TRIBUNAL_CATEGORIAS = [
  'Juzgados',
  'Tribunales',
  'Dependencias'
];

/**
 * Normaliza cadenas para comparación sin acentos ni mayúsculas.
 */
function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Escapa caracteres HTML para evitar inyección XSS al renderizar plantillas.
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Extrae automáticamente la URL limpia dentro de src="..." cuando el usuario
 * pega el código HTML completo <iframe src="https://..."></iframe>.
 */
export function extractEmbedUrl(rawInput) {
  return db.extractCleanEmbedUrl(rawInput);
}

/**
 * Resuelve la clasificación institucional ('Juzgados', 'Tribunales' o 'Dependencias')
 * de un registro, asignando una por defecto según el nombre si no tiene clasificación guardada.
 */
export function resolveTribunalCategoria(row) {
  return db.resolveTribunalCategoria(row);
}

/**
 * Valida y normaliza una URL HTTP/HTTPS segura para enlaces o iframes.
 */
function sanitizeHttpUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return '';

  const candidate = /^(www\.|maps\.google\.|google\.com\/maps|goo\.gl\/maps|maps\.app\.goo\.gl)/i.test(value)
    ? `https://${value}`
    : value;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Devuelve la clase de acento visual coherente con la paleta del sitio según la clasificación.
 */
function getCategoriaBadgeClass(categoria) {
  const norm = normalizeText(categoria);
  if (norm === 'juzgados') return 'tribunal-badge-juzgados';
  if (norm === 'tribunales') return 'tribunal-badge-tribunales';
  if (norm === 'dependencias') return 'tribunal-badge-dependencias';
  return 'tribunal-badge-default';
}

function getCategoriaIcon(categoria) {
  const norm = normalizeText(categoria);
  if (norm === 'juzgados') return '🏛️';
  if (norm === 'tribunales') return '⚖️';
  if (norm === 'dependencias') return '🏢';
  return '📍';
}

export class TribunalesManager {
  static state = {
    tribunales: [],
    isLoading: false,
    error: null,
    selectedCategoria: 'all',
    adminSelectedCategoria: 'all',
    editingId: null,
    deletingTribunal: null,
    container: null,
    adminContainer: null,
    onAdminMutated: null,
    initialized: false
  };

  static init() {
    if (this.state.initialized) return;
    this.state.initialized = true;

    // Limpiar modales de admin del DOM inmediatamente si el usuario cierra sesión
    auth.onAuthStateChanged(() => {
      if (!auth.isAdmin()) {
        this.unmountAdminModals();
      }
    });

    // Cerrar modales activos con tecla Escape
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const deleteModal = document.getElementById('tribunal-delete-modal');
      if (deleteModal?.classList.contains('active')) {
        this.closeDeleteConfirmModal();
        return;
      }
      const formModal = document.getElementById('tribunal-form-modal');
      if (formModal?.classList.contains('active')) {
        this.closeFormModal();
      }
    });
  }

  /**
   * Remueve completamente cualquier modal de administración del DOM
   * para garantizar que visitantes sin sesión no tengan ningún formulario en el DOM.
   */
  static unmountAdminModals() {
    const formModal = document.getElementById('tribunal-form-modal');
    const deleteModal = document.getElementById('tribunal-delete-modal');
    if (formModal) {
      formModal.remove();
      document.body.style.overflow = '';
    }
    if (deleteModal) {
      deleteModal.remove();
      document.body.style.overflow = '';
    }
    this.state.editingId = null;
    this.state.deletingTribunal = null;
  }

  /**
   * Renderiza la vista pública/admin "Ubicaciones de Tribunales" (#tribunales).
   */
  static async render(container) {
    if (!container) return;
    this.init();
    this.state.container = container;

    const isAdmin = auth.isAdmin();
    if (!isAdmin) {
      this.unmountAdminModals();
    }

    // Asegurar que la categoría activa siga siendo válida
    if (
      this.state.selectedCategoria !== 'all' &&
      !TRIBUNAL_CATEGORIAS.some(c => normalizeText(c) === normalizeText(this.state.selectedCategoria))
    ) {
      this.state.selectedCategoria = 'all';
    }

    this.state.isLoading = true;
    this.state.error = null;
    this.renderShell(container);

    await this.loadData();
    this.state.isLoading = false;

    this.renderShell(container);
  }

  static async loadData() {
    try {
      this.state.error = null;
      const rows = await db.getAllTribunales();
      this.state.tribunales = Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.error('[Tribunales] Error al cargar registros:', err);
      this.state.error = err?.message || 'No se pudieron cargar las ubicaciones de tribunales.';
      this.state.tribunales = [];
    }
  }

  /**
   * Filtra el listado únicamente por las tres categorías independientes:
   * "Juzgados", "Tribunales" y "Dependencias" (o devuelve todo en "Todos").
   */
  static getFilteredTribunales(selectedCat = this.state.selectedCategoria) {
    if (!selectedCat || selectedCat === 'all') {
      return this.state.tribunales;
    }

    const targetNorm = normalizeText(selectedCat);
    return this.state.tribunales.filter(t => {
      const cat = t.categoria || resolveTribunalCategoria(t).categoria;
      return normalizeText(cat) === targetNorm;
    });
  }

  /**
   * Renderiza la sección #tribunales: sin buscador y con barra de filtros fija
   * ("Todos", "Juzgados", "Tribunales", "Dependencias").
   */
  static renderShell(container) {
    const isAdmin = auth.isAdmin();
    const filtered = this.getFilteredTribunales(this.state.selectedCategoria);
    const hasActiveFilter = this.state.selectedCategoria !== 'all';

    container.innerHTML = `
      <div class="container tribunales-page" style="padding-top: 2rem;">
        <!-- Encabezado de Sección -->
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🏛️ Ubicaciones de Tribunales</h2>
            <p class="section-subtitle">
              Directorio interactivo de juzgados, tribunales y dependencias con mapa integrado y acceso directo a rutas en Google Maps.
            </p>
          </div>
          ${isAdmin ? `
            <div class="tribunales-header-actions">
              <button type="button" class="btn btn-gold" id="btn-add-tribunal">
                <span>+ Agregar tribunal</span>
              </button>
            </div>
          ` : ''}
        </div>

        <!-- Barra de Filtros Propia e Independiente de Tribunales (sin buscador) -->
        <div class="tribunales-filter-bar" id="tribunales-category-filters" role="group" aria-label="Filtrar ubicaciones por tipo">
          <span class="filter-chips-label">Filtrar por:</span>
          <button
            type="button"
            class="chip-btn tribunales-cat-btn ${this.state.selectedCategoria === 'all' ? 'active' : ''}"
            data-tribunal-categoria="all"
          >
            Todos
          </button>
          ${TRIBUNAL_CATEGORIAS.map(cat => {
            const isActive = normalizeText(this.state.selectedCategoria) === normalizeText(cat);
            return `
              <button
                type="button"
                class="chip-btn tribunales-cat-btn ${isActive ? 'active' : ''}"
                data-tribunal-categoria="${escapeHtml(cat)}"
              >
                ${escapeHtml(cat)}
              </button>
            `;
          }).join('')}
        </div>

        <!-- Barra de resumen / conteo -->
        <div class="tribunales-status-bar">
          <span class="tribunales-count-text" id="tribunales-results-summary">
            ${this.state.isLoading
              ? 'Consultando ubicaciones en Supabase...'
              : `Mostrando <strong>${filtered.length}</strong> ${filtered.length === 1 ? 'ubicación' : 'ubicaciones'}${hasActiveFilter ? ` en <strong>${escapeHtml(this.state.selectedCategoria)}</strong>` : ''}`
            }
          </span>
          <button
            type="button"
            id="btn-clear-tribunales-filters"
            class="btn btn-secondary btn-sm ${hasActiveFilter ? '' : 'hidden'}"
          >
            ✕ Mostrar todos
          </button>
        </div>

        <!-- Contenido Principal (Carga / Error / Cuadrícula de Tarjetas) -->
        <div id="tribunales-grid-container">
          ${this.renderGridContentHTML(filtered)}
        </div>
      </div>
    `;

    this.bindViewEvents();
  }

  /**
   * Genera el HTML del estado actual del grid (cargando, error, vacío o tarjetas).
   */
  static renderGridContentHTML(filtered) {
    const isAdmin = auth.isAdmin();

    if (this.state.isLoading) {
      return `
        <div class="tribunales-state-card">
          <div class="tribunales-spinner" aria-hidden="true"></div>
          <h3>Cargando ubicaciones de tribunales...</h3>
          <p>Conectando con la base de datos de la Biblioteca Jurídica Universitaria ICEP.</p>
        </div>
      `;
    }

    if (this.state.error) {
      return `
        <div class="alert alert-danger tribunales-error-box">
          <span class="alert-icon">⚠️</span>
          <div class="alert-content">
            <strong>No fue posible cargar las ubicaciones</strong>
            <p>${escapeHtml(this.state.error)}</p>
            <button type="button" class="btn btn-outline btn-sm" id="btn-retry-tribunales" style="margin-top: 0.75rem;">
              🔄 Reintentar
            </button>
          </div>
        </div>
      `;
    }

    if (this.state.tribunales.length === 0) {
      return `
        <div class="tribunales-state-card">
          <span class="tribunales-state-icon">🗺️</span>
          <h3>Aún no hay ubicaciones registradas</h3>
          <p>
            ${isAdmin
              ? 'Utiliza el botón "+ Agregar tribunal" para registrar la primera ubicación en Supabase.'
              : 'Próximamente se publicarán las ubicaciones oficiales de juzgados, tribunales y dependencias.'}
          </p>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        <div class="tribunales-state-card">
          <span class="tribunales-state-icon">🏛️</span>
          <h3>Sin registros en "${escapeHtml(this.state.selectedCategoria)}"</h3>
          <p>No hay ubicaciones clasificadas actualmente en esta categoría.</p>
          <button type="button" class="btn btn-outline btn-sm" id="btn-empty-reset-filters" style="margin-top: 1rem;">
            Ver todos
          </button>
        </div>
      `;
    }

    return `
      <div class="tribunales-grid">
        ${filtered.map(t => this.renderTribunalCardHTML(t, isAdmin)).join('')}
      </div>
    `;
  }

  /**
   * Genera el HTML de una tarjeta individual.
   * Visitantes sin sesión NO reciben ningún botón de editar o quitar en el DOM.
   */
  static renderTribunalCardHTML(tribunal, isAdmin) {
    const safeId = escapeHtml(String(tribunal.id ?? ''));
    const safeNombre = escapeHtml(tribunal.nombre || 'Ubicación sin nombre');
    const categoria = tribunal.categoria || resolveTribunalCategoria(tribunal).categoria;
    const safeCategoria = escapeHtml(categoria);
    const safeDireccion = escapeHtml(tribunal.direccion || 'Dirección no especificada');
    const safeEmbedUrl = sanitizeHttpUrl(tribunal.embed_url);
    const safeMapsUrl = sanitizeHttpUrl(tribunal.maps_url);
    const badgeClass = getCategoriaBadgeClass(categoria);

    return `
      <article class="tribunal-card" data-tribunal-id="${safeId}" data-tribunal-categoria-item="${safeCategoria}">
        <!-- Arriba: Iframe responsivo de Google Maps -->
        <div class="tribunal-map-wrapper">
          ${safeEmbedUrl ? `
            <iframe
              src="${escapeHtml(safeEmbedUrl)}"
              class="tribunal-map-iframe"
              title="Ubicación en mapa de ${safeNombre}"
              loading="lazy"
              referrerpolicy="no-referrer-when-downgrade"
              allowfullscreen
            ></iframe>
          ` : `
            <div class="tribunal-map-placeholder">
              <span>🗺️</span>
              <small>Mapa incrustado no disponible</small>
            </div>
          `}
        </div>

        <!-- Abajo: Clasificación, nombre, dirección y botón de ruta -->
        <div class="tribunal-card-body">
          <div class="tribunal-card-meta">
            <span class="tribunal-materia-badge ${badgeClass}">
              ${getCategoriaIcon(categoria)} ${safeCategoria}
            </span>
          </div>

          <h3 class="tribunal-title">${safeNombre}</h3>

          <p class="tribunal-address">
            <span class="tribunal-address-icon" aria-hidden="true">📍</span>
            <span>${safeDireccion}</span>
          </p>

          <div class="tribunal-card-footer">
            ${safeMapsUrl ? `
              <a
                href="${escapeHtml(safeMapsUrl)}"
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn-gold tribunal-maps-btn"
              >
                <span>🗺️ Abrir ruta en Google Maps</span>
                <span aria-hidden="true">↗</span>
              </a>
            ` : `
              <span class="btn btn-secondary tribunal-maps-btn tribunal-maps-btn-disabled">
                Ruta no disponible
              </span>
            `}

            ${isAdmin ? `
              <div class="tribunal-admin-actions" aria-label="Acciones de administrador para ${safeNombre}">
                <button
                  type="button"
                  class="btn btn-secondary btn-sm tribunal-btn-edit"
                  data-tribunal-edit="${safeId}"
                  title="Editar datos y clasificación"
                >
                  ✏️ Editar
                </button>
                <button
                  type="button"
                  class="btn btn-danger btn-sm tribunal-btn-delete"
                  data-tribunal-delete="${safeId}"
                  title="Quitar este registro de Supabase"
                >
                  🗑️ Quitar
                </button>
              </div>
            ` : ''}
          </div>
        </div>
      </article>
    `;
  }

  /**
   * Actualiza los botones de filtro activos y la cuadrícula en #tribunales.
   */
  static updateFilterChipsAndGrid() {
    const filtered = this.getFilteredTribunales(this.state.selectedCategoria);
    const hasActiveFilter = this.state.selectedCategoria !== 'all';

    document.querySelectorAll('#tribunales-category-filters [data-tribunal-categoria]').forEach(btn => {
      const val = btn.getAttribute('data-tribunal-categoria');
      const isActive = val === 'all'
        ? this.state.selectedCategoria === 'all'
        : normalizeText(val) === normalizeText(this.state.selectedCategoria);
      btn.classList.toggle('active', isActive);
    });

    const summaryEl = document.getElementById('tribunales-results-summary');
    if (summaryEl) {
      summaryEl.innerHTML = `Mostrando <strong>${filtered.length}</strong> ${filtered.length === 1 ? 'ubicación' : 'ubicaciones'}${hasActiveFilter ? ` en <strong>${escapeHtml(this.state.selectedCategoria)}</strong>` : ''}`;
    }

    const clearBtn = document.getElementById('btn-clear-tribunales-filters');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !hasActiveFilter);
    }

    const gridContainer = document.getElementById('tribunales-grid-container');
    if (gridContainer) {
      gridContainer.innerHTML = this.renderGridContentHTML(filtered);
      this.bindGridActionEvents();
    }
  }

  static bindViewEvents() {
    document.querySelectorAll('#tribunales-category-filters [data-tribunal-categoria]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.state.selectedCategoria = btn.getAttribute('data-tribunal-categoria') || 'all';
        this.updateFilterChipsAndGrid();
      });
    });

    document.getElementById('btn-clear-tribunales-filters')?.addEventListener('click', () => {
      this.resetFilters();
    });

    document.getElementById('btn-add-tribunal')?.addEventListener('click', () => {
      if (!auth.isAdmin()) return;
      this.openCreateModal();
    });

    this.bindGridActionEvents();
  }

  static bindGridActionEvents() {
    document.getElementById('btn-retry-tribunales')?.addEventListener('click', () => {
      if (this.state.container) {
        this.render(this.state.container);
      }
    });

    document.getElementById('btn-empty-reset-filters')?.addEventListener('click', () => {
      this.resetFilters();
    });

    if (!auth.isAdmin()) return;

    document.querySelectorAll('[data-tribunal-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tribunal-edit');
        const tribunal = this.state.tribunales.find(t => String(t.id) === String(id));
        if (tribunal) {
          this.openEditModal(tribunal);
        }
      });
    });

    document.querySelectorAll('[data-tribunal-delete]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tribunal-delete');
        const tribunal = this.state.tribunales.find(t => String(t.id) === String(id));
        if (tribunal) {
          this.openDeleteConfirmModal(tribunal);
        }
      });
    });
  }

  static resetFilters() {
    this.state.selectedCategoria = 'all';
    this.updateFilterChipsAndGrid();
  }

  /* ==========================================================================
     PANEL REUTILIZABLE DE ADMINISTRACIÓN DE TRIBUNALES (/admin y #admin)
     ========================================================================== */

  /**
   * Renderiza la sección administrativa de Tribunales dentro de /admin o #admin
   * con tabla de registros, cambio rápido de clasificación (Juzgados / Tribunales / Dependencias),
   * botón "+ Agregar tribunal", "Editar" y "Quitar".
   */
  static async renderAdminManager(container, { onMutated = null, skipFetch = false } = {}) {
    if (!container || !auth.isAdmin()) return;
    this.init();
    this.state.adminContainer = container;
    this.state.onAdminMutated = onMutated;

    if (!skipFetch) {
      container.innerHTML = `
        <div class="tribunales-state-card" style="padding: 2rem 1.5rem;">
          <div class="tribunales-spinner" aria-hidden="true"></div>
          <h3>Cargando registros de Tribunales...</h3>
          <p>Consultando la tabla <code>tribunales</code> en Supabase.</p>
        </div>
      `;
      await this.loadData();
    }

    const filtered = this.getFilteredTribunales(this.state.adminSelectedCategoria);

    container.innerHTML = `
      <div class="admin-tribunales-panel">
        <div class="admin-tribunales-header">
          <div>
            <h3 class="admin-tribunales-title">🏛️ Administración de Tribunales</h3>
            <p class="admin-tribunales-subtitle">
              Clasifica cada registro en <strong>Juzgados</strong>, <strong>Tribunales</strong> o <strong>Dependencias</strong>, agrega nuevas ubicaciones o edita las existentes.
            </p>
          </div>
          <button type="button" class="btn btn-gold btn-sm" id="btn-admin-panel-add-tribunal">
            <span>+ Agregar tribunal</span>
          </button>
        </div>

        <div class="tribunales-filter-bar admin-tribunales-filters" id="admin-tribunales-filters" role="group" aria-label="Filtrar administración de tribunales">
          <span class="filter-chips-label">Ver:</span>
          <button
            type="button"
            class="chip-btn ${this.state.adminSelectedCategoria === 'all' ? 'active' : ''}"
            data-admin-tribunal-cat="all"
          >
            Todos (${this.state.tribunales.length})
          </button>
          ${TRIBUNAL_CATEGORIAS.map(cat => {
            const count = this.getFilteredTribunales(cat).length;
            const isActive = normalizeText(this.state.adminSelectedCategoria) === normalizeText(cat);
            return `
              <button
                type="button"
                class="chip-btn ${isActive ? 'active' : ''}"
                data-admin-tribunal-cat="${escapeHtml(cat)}"
              >
                ${escapeHtml(cat)} (${count})
              </button>
            `;
          }).join('')}
        </div>

        ${this.state.error ? `
          <div class="alert alert-danger" style="margin-bottom: 1rem;">
            <span class="alert-icon">⚠️</span>
            <div class="alert-content">
              <strong>Error al cargar tribunales:</strong>
              <p>${escapeHtml(this.state.error)}</p>
            </div>
          </div>
        ` : filtered.length === 0 ? `
          <div class="tribunales-state-card" style="padding: 2rem 1.5rem;">
            <span class="tribunales-state-icon">🗺️</span>
            <h3>${this.state.tribunales.length === 0 ? 'Aún no hay ubicaciones registradas' : `Sin registros en "${escapeHtml(this.state.adminSelectedCategoria)}"`}</h3>
            <p>${this.state.tribunales.length === 0 ? 'Haz clic en "+ Agregar tribunal" para crear el primer registro.' : 'Cambia de filtro o agrega una nueva ubicación en esta categoría.'}</p>
          </div>
        ` : `
          <div class="table-responsive">
            <table class="admin-table admin-tribunales-table">
              <thead>
                <tr>
                  <th>Nombre y Dirección</th>
                  <th>Clasificación</th>
                  <th style="text-align: right;">Acciones</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map(t => {
                  const safeId = escapeHtml(String(t.id ?? ''));
                  const categoria = t.categoria || resolveTribunalCategoria(t).categoria;
                  const safeMapsUrl = sanitizeHttpUrl(t.maps_url);
                  return `
                    <tr>
                      <td>
                        <strong>${escapeHtml(t.nombre || 'Sin nombre')}</strong>
                        <br>
                        <small style="color: var(--color-text-muted);">📍 ${escapeHtml(t.direccion || 'Sin dirección')}</small>
                      </td>
                      <td>
                        <div class="admin-tribunal-cat-cell">
                          <select
                            class="form-select admin-tribunal-cat-select"
                            data-admin-cat-select="${safeId}"
                            aria-label="Clasificación de ${escapeHtml(t.nombre || 'tribunal')}"
                          >
                            ${TRIBUNAL_CATEGORIAS.map(opt => `
                              <option value="${escapeHtml(opt)}" ${normalizeText(categoria) === normalizeText(opt) ? 'selected' : ''}>
                                ${escapeHtml(opt)}
                              </option>
                            `).join('')}
                          </select>
                          ${t.isCategoriaInferred ? `
                            <small class="admin-tribunal-inferred-note" title="Asignada automáticamente según el nombre porque el registro previo no tenía una de estas tres clasificaciones">
                              Sugerida por nombre
                            </small>
                          ` : ''}
                        </div>
                      </td>
                      <td style="text-align: right;">
                        <div class="admin-actions-cell" style="justify-content: flex-end;">
                          ${safeMapsUrl ? `
                            <a href="${escapeHtml(safeMapsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" title="Abrir en Google Maps">🗺️</a>
                          ` : ''}
                          <button type="button" class="btn btn-secondary btn-sm" data-admin-tribunal-edit="${safeId}" title="Editar registro">✏️ Editar</button>
                          <button type="button" class="btn btn-danger btn-sm" data-admin-tribunal-delete="${safeId}" title="Quitar registro">🗑️ Quitar</button>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;

    this.bindAdminManagerEvents(container);
  }

  static bindAdminManagerEvents(container) {
    if (!auth.isAdmin()) return;

    container.querySelector('#btn-admin-panel-add-tribunal')?.addEventListener('click', () => {
      this.openCreateModal();
    });

    container.querySelectorAll('[data-admin-tribunal-cat]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.state.adminSelectedCategoria = btn.getAttribute('data-admin-tribunal-cat') || 'all';
        this.renderAdminManager(container, { onMutated: this.state.onAdminMutated, skipFetch: true });
      });
    });

    // Cambio directo de clasificación desde la tabla de /admin
    container.querySelectorAll('[data-admin-cat-select]').forEach(selectEl => {
      selectEl.addEventListener('change', async () => {
        const id = selectEl.getAttribute('data-admin-cat-select');
        const newCat = selectEl.value;
        const tribunal = this.state.tribunales.find(t => String(t.id) === String(id));
        if (!tribunal) return;

        const prevCat = tribunal.categoria;
        selectEl.disabled = true;

        try {
          await db.updateTribunal(tribunal.id, {
            nombre: tribunal.nombre,
            categoria: newCat
          });
          window.showToast?.(`"${tribunal.nombre}" clasificado en ${newCat}.`, 'success');
          await this.refreshAfterMutation();
        } catch (err) {
          console.error('[Tribunales Admin] Error actualizando clasificación:', err);
          selectEl.value = prevCat;
          window.showToast?.(`No se pudo guardar la clasificación: ${err?.message || 'Error'}`, 'error');
        } finally {
          selectEl.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-admin-tribunal-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-admin-tribunal-edit');
        const tribunal = this.state.tribunales.find(t => String(t.id) === String(id));
        if (tribunal) {
          this.openEditModal(tribunal);
        }
      });
    });

    container.querySelectorAll('[data-admin-tribunal-delete]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-admin-tribunal-delete');
        const tribunal = this.state.tribunales.find(t => String(t.id) === String(id));
        if (tribunal) {
          this.openDeleteConfirmModal(tribunal);
        }
      });
    });
  }

  /**
   * Refresca tanto la vista #tribunales como el panel de administración (/admin o #admin)
   * si alguno está montado actualmente en el DOM.
   */
  static async refreshAfterMutation() {
    await this.loadData();

    if (this.state.container && document.body.contains(this.state.container) && this.state.container.querySelector('.tribunales-page')) {
      this.renderShell(this.state.container);
    }

    if (this.state.adminContainer && document.body.contains(this.state.adminContainer)) {
      await this.renderAdminManager(this.state.adminContainer, {
        onMutated: this.state.onAdminMutated,
        skipFetch: true
      });
    }

    if (typeof this.state.onAdminMutated === 'function') {
      try {
        await this.state.onAdminMutated(this.state.tribunales);
      } catch (err) {
        console.warn('[Tribunales] Error en callback onAdminMutated:', err);
      }
    }
  }

  /* ==========================================================================
     MODALES DE ADMINISTRACIÓN (SOLO SE MONTAN EN DOM CON SESIÓN ACTIVA)
     ========================================================================== */

  static ensureAdminFormModalDOM() {
    if (!auth.isAdmin()) return null;

    let modal = document.getElementById('tribunal-form-modal');
    if (modal) return modal;

    const modalHTML = `
      <div id="tribunal-form-modal" class="viewer-modal-backdrop" aria-hidden="true">
        <div class="viewer-modal-dialog modal-form-dialog">
          <div class="viewer-modal-header">
            <div class="viewer-header-info">
              <span class="badge badge-admin">🏛️ Administración de Tribunales</span>
              <h2 class="viewer-title" id="tribunal-modal-title">Agregar Tribunal</h2>
              <p class="modal-subtitle" id="tribunal-modal-subtitle">
                Registra un juzgado, tribunal o dependencia en la base de datos de Supabase.
              </p>
            </div>
            <button type="button" id="tribunal-modal-close" class="btn-close-modal" aria-label="Cerrar modal">✕</button>
          </div>

          <form id="tribunal-admin-form" class="modal-form-body" novalidate>
            <div class="login-error-msg" id="tribunal-form-error"></div>

            <div class="form-grid">
              <div class="form-group full-width">
                <label for="tribunal-input-nombre" class="form-label">
                  Nombre <span class="req">*</span>
                </label>
                <input
                  type="text"
                  id="tribunal-input-nombre"
                  class="form-input"
                  placeholder="Ej: Juzgado Primero Familiar, Tribunal Superior de Justicia, Fiscalía General..."
                  required
                >
              </div>

              <div class="form-group full-width">
                <label for="tribunal-input-categoria" class="form-label">
                  Clasificación <span class="req">*</span>
                </label>
                <select id="tribunal-input-categoria" class="form-select" required>
                  <option value="">Selecciona una clasificación...</option>
                  ${TRIBUNAL_CATEGORIAS.map(cat => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('')}
                </select>
                <small id="tribunal-categoria-hint" class="tribunal-field-hint hidden"></small>
              </div>

              <div class="form-group full-width">
                <label for="tribunal-input-direccion" class="form-label">
                  Dirección <span class="req">*</span>
                </label>
                <input
                  type="text"
                  id="tribunal-input-direccion"
                  class="form-input"
                  placeholder="Ej: Calle Zaragoza s/n, Zona Centro, C.P. 34000, Victoria de Durango, Dgo."
                  required
                >
              </div>

              <div class="form-group full-width">
                <label for="tribunal-input-maps-url" class="form-label">
                  Link directo de Google Maps (<code>maps_url</code>) <span class="req">*</span>
                </label>
                <input
                  type="url"
                  id="tribunal-input-maps-url"
                  class="form-input"
                  placeholder="https://maps.google.com/?q=... o https://maps.app.goo.gl/..."
                  required
                >
              </div>

              <div class="form-group full-width">
                <label for="tribunal-input-embed-url" class="form-label">
                  Código HTML o Link de mapa incrustado (<code>embed_url</code>) <span class="req">*</span>
                </label>
                <textarea
                  id="tribunal-input-embed-url"
                  class="form-textarea"
                  rows="3"
                  placeholder='Pega aquí el código completo <iframe src="https://www.google.com/maps/embed?..."></iframe> o directamente la URL limpia.'
                  required
                ></textarea>
                <small class="tribunal-field-hint">
                  💡 En Google Maps ve a <strong>Compartir → Incorporar un mapa → Copiar HTML</strong> y pégalo aquí: extraeremos automáticamente solo la URL de <code>src="..."</code>.
                </small>
                <div id="tribunal-embed-feedback" class="tribunal-embed-feedback hidden"></div>
                <div id="tribunal-embed-preview-wrap" class="tribunal-embed-preview-wrap hidden">
                  <span class="tribunal-preview-label">Vista previa del mapa:</span>
                  <div class="tribunal-map-wrapper tribunal-map-preview">
                    <iframe
                      id="tribunal-embed-preview-iframe"
                      class="tribunal-map-iframe"
                      title="Vista previa de mapa"
                      loading="lazy"
                      referrerpolicy="no-referrer-when-downgrade"
                    ></iframe>
                  </div>
                </div>
              </div>
            </div>

            <div class="modal-form-footer">
              <button type="button" id="tribunal-btn-cancel" class="btn btn-secondary">Cancelar</button>
              <button type="submit" id="tribunal-btn-submit" class="btn btn-gold">
                <span>Guardar</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    modal = document.getElementById('tribunal-form-modal');

    const closeModal = () => this.closeFormModal();
    document.getElementById('tribunal-modal-close')?.addEventListener('click', closeModal);
    document.getElementById('tribunal-btn-cancel')?.addEventListener('click', closeModal);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    // Extracción inteligente en vivo cuando el admin pega un <iframe> completo
    const embedTextarea = document.getElementById('tribunal-input-embed-url');
    const handleEmbedInput = () => {
      const raw = embedTextarea?.value || '';
      const trimmed = raw.trim();
      const isPlainHttpUrl = /^['"]?https?:\/\/[^\s<>'"]+['"]?$/i.test(trimmed);
      const hasIframeHtml = !isPlainHttpUrl && (/<iframe\b/i.test(trimmed) || /\bsrc\s*=/i.test(trimmed));
      const cleaned = extractEmbedUrl(raw);
      const feedbackEl = document.getElementById('tribunal-embed-feedback');
      const previewWrap = document.getElementById('tribunal-embed-preview-wrap');
      const previewIframe = document.getElementById('tribunal-embed-preview-iframe');

      if (hasIframeHtml && cleaned && cleaned !== trimmed) {
        embedTextarea.value = cleaned;
        if (feedbackEl) {
          feedbackEl.className = 'tribunal-embed-feedback feedback-success';
          feedbackEl.textContent = '✅ Código <iframe> detectado: se extrajo automáticamente la URL limpia para guardar.';
        }
      } else if (cleaned && /maps\.app\.goo\.gl|goo\.gl\/maps/i.test(cleaned)) {
        if (feedbackEl) {
          feedbackEl.className = 'tribunal-embed-feedback feedback-warning';
          feedbackEl.textContent = '⚠️ Parece un enlace corto de Google Maps. Para que el mapa incrustado cargue correctamente, usa la opción "Incorporar un mapa" de Google Maps.';
        }
      } else if (feedbackEl && !hasIframeHtml) {
        feedbackEl.className = 'tribunal-embed-feedback hidden';
        feedbackEl.textContent = '';
      }

      const validPreviewUrl = sanitizeHttpUrl(cleaned);
      if (validPreviewUrl && previewWrap && previewIframe) {
        if (previewIframe.getAttribute('src') !== validPreviewUrl) {
          previewIframe.setAttribute('src', validPreviewUrl);
        }
        previewWrap.classList.remove('hidden');
      } else if (previewWrap && previewIframe) {
        previewWrap.classList.add('hidden');
        previewIframe.removeAttribute('src');
      }
    };

    embedTextarea?.addEventListener('input', handleEmbedInput);
    embedTextarea?.addEventListener('paste', () => {
      setTimeout(handleEmbedInput, 0);
    });

    // Envío del formulario
    document.getElementById('tribunal-admin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.handleFormSubmit();
    });

    return modal;
  }

  static openCreateModal() {
    if (!auth.isAdmin()) return;

    const modal = this.ensureAdminFormModalDOM();
    if (!modal) return;

    this.state.editingId = null;

    document.getElementById('tribunal-admin-form')?.reset();
    document.getElementById('tribunal-modal-title').textContent = 'Agregar Tribunal';
    document.getElementById('tribunal-modal-subtitle').textContent = 'Clasifica el registro en Juzgados, Tribunales o Dependencias y guarda su ubicación en Supabase.';
    document.getElementById('tribunal-btn-submit').innerHTML = '<span>💾 Guardar Registro</span>';
    this.clearFormFeedback();

    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    setTimeout(() => document.getElementById('tribunal-input-nombre')?.focus(), 80);
  }

  static openEditModal(tribunal) {
    if (!auth.isAdmin() || !tribunal) return;

    const modal = this.ensureAdminFormModalDOM();
    if (!modal) return;

    this.state.editingId = tribunal.id;

    document.getElementById('tribunal-admin-form')?.reset();
    document.getElementById('tribunal-modal-title').textContent = 'Editar Ubicación';
    document.getElementById('tribunal-modal-subtitle').textContent = 'Actualiza los datos, clasificación o mapa de este registro en Supabase.';
    document.getElementById('tribunal-btn-submit').innerHTML = '<span>💾 Guardar Cambios</span>';
    this.clearFormFeedback();

    const resolved = resolveTribunalCategoria(tribunal);
    const categoria = tribunal.categoria || resolved.categoria;

    document.getElementById('tribunal-input-nombre').value = tribunal.nombre || '';
    document.getElementById('tribunal-input-categoria').value = categoria;
    document.getElementById('tribunal-input-direccion').value = tribunal.direccion || '';
    document.getElementById('tribunal-input-maps-url').value = tribunal.maps_url || '';
    document.getElementById('tribunal-input-embed-url').value = tribunal.embed_url || '';

    const catHint = document.getElementById('tribunal-categoria-hint');
    if (catHint && (tribunal.isCategoriaInferred || resolved.isInferred)) {
      catHint.textContent = `ℹ️ Clasificación sugerida automáticamente según el nombre ("${categoria}"). Puedes confirmarla o cambiarla al guardar.`;
      catHint.classList.remove('hidden');
    }

    const validPreviewUrl = sanitizeHttpUrl(tribunal.embed_url);
    const previewWrap = document.getElementById('tribunal-embed-preview-wrap');
    const previewIframe = document.getElementById('tribunal-embed-preview-iframe');
    if (validPreviewUrl && previewWrap && previewIframe) {
      previewIframe.setAttribute('src', validPreviewUrl);
      previewWrap.classList.remove('hidden');
    }

    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  static clearFormFeedback() {
    const errorEl = document.getElementById('tribunal-form-error');
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.remove('visible');
    }
    const catHint = document.getElementById('tribunal-categoria-hint');
    if (catHint) {
      catHint.textContent = '';
      catHint.classList.add('hidden');
    }
    const feedbackEl = document.getElementById('tribunal-embed-feedback');
    if (feedbackEl) {
      feedbackEl.className = 'tribunal-embed-feedback hidden';
      feedbackEl.textContent = '';
    }
    const previewWrap = document.getElementById('tribunal-embed-preview-wrap');
    const previewIframe = document.getElementById('tribunal-embed-preview-iframe');
    if (previewWrap) previewWrap.classList.add('hidden');
    if (previewIframe) previewIframe.removeAttribute('src');
  }

  static closeFormModal() {
    const modal = document.getElementById('tribunal-form-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }
    this.state.editingId = null;
  }

  static showFormError(message) {
    const errorEl = document.getElementById('tribunal-form-error');
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.classList.add('visible');
    }
  }

  static async handleFormSubmit() {
    if (!auth.isAdmin()) {
      window.showToast?.('Se requiere una sesión de administrador activa.', 'error');
      return;
    }

    const nombre = document.getElementById('tribunal-input-nombre')?.value.trim() || '';
    const categoria = document.getElementById('tribunal-input-categoria')?.value.trim() || '';
    const direccion = document.getElementById('tribunal-input-direccion')?.value.trim() || '';
    const rawMapsUrl = document.getElementById('tribunal-input-maps-url')?.value.trim() || '';
    const rawEmbedInput = document.getElementById('tribunal-input-embed-url')?.value.trim() || '';

    const cleanEmbedUrl = extractEmbedUrl(rawEmbedInput);
    const mapsUrl = sanitizeHttpUrl(rawMapsUrl);
    const embedUrl = sanitizeHttpUrl(cleanEmbedUrl);

    if (!nombre) {
      this.showFormError('Por favor ingresa el nombre.');
      return;
    }
    if (!TRIBUNAL_CATEGORIAS.includes(categoria)) {
      this.showFormError('Por favor selecciona una clasificación: Juzgados, Tribunales o Dependencias.');
      return;
    }
    if (!direccion) {
      this.showFormError('Por favor ingresa la dirección.');
      return;
    }
    if (!mapsUrl) {
      this.showFormError('Por favor ingresa un enlace válido de Google Maps (debe iniciar con https://).');
      return;
    }
    if (!embedUrl) {
      this.showFormError('Por favor ingresa una URL de mapa incrustado válida o pega el código completo <iframe> de Google Maps.');
      return;
    }

    const submitBtn = document.getElementById('tribunal-btn-submit');
    const isEditing = this.state.editingId !== null && this.state.editingId !== undefined;

    try {
      const errorEl = document.getElementById('tribunal-form-error');
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.remove('visible');
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>⏳ Guardando en Supabase...</span>';
      }

      const payload = {
        nombre,
        categoria,
        direccion,
        maps_url: mapsUrl,
        embed_url: embedUrl
      };

      if (isEditing) {
        await db.updateTribunal(this.state.editingId, payload);
        window.showToast?.(`"${nombre}" actualizado correctamente.`, 'success');
      } else {
        await db.addTribunal(payload);
        if (this.state.selectedCategoria !== 'all' && normalizeText(this.state.selectedCategoria) !== normalizeText(categoria)) {
          this.state.selectedCategoria = 'all';
        }
        window.showToast?.(`"${nombre}" agregado correctamente en ${categoria}.`, 'success');
      }

      this.closeFormModal();
      await this.refreshAfterMutation();
    } catch (err) {
      console.error('[Tribunales] Error al guardar:', err);
      this.showFormError(err?.message || 'Error al guardar en Supabase. Verifica tu sesión y permisos.');
      window.showToast?.('No se pudo guardar el registro en Supabase.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = isEditing ? '<span>💾 Guardar Cambios</span>' : '<span>💾 Guardar Registro</span>';
      }
    }
  }

  /* ==========================================================================
     MODAL DE CONFIRMACIÓN PARA QUITAR / ELIMINAR TRIBUNAL
     ========================================================================== */

  static ensureDeleteModalDOM() {
    if (!auth.isAdmin()) return null;

    let modal = document.getElementById('tribunal-delete-modal');
    if (modal) return modal;

    const modalHTML = `
      <div id="tribunal-delete-modal" class="viewer-modal-backdrop" aria-hidden="true">
        <div class="viewer-modal-dialog login-modal-dialog">
          <div class="viewer-modal-header">
            <div class="viewer-header-info">
              <span class="badge badge-rejected">⚠️ Confirmar Eliminación</span>
              <h2 class="viewer-title">Quitar Ubicación</h2>
            </div>
            <button type="button" id="tribunal-delete-close" class="btn-close-modal" aria-label="Cerrar">✕</button>
          </div>

          <div class="modal-form-body">
            <p style="font-size: 0.95rem; color: var(--color-text-main); margin-bottom: 0.75rem;">
              ¿Estás seguro de que deseas quitar la tarjeta de <strong id="tribunal-delete-name"></strong>?
            </p>
            <p style="font-size: 0.85rem; color: var(--color-text-muted);">
              Este registro se eliminará permanentemente de la tabla <code>tribunales</code> en Supabase y dejará de ser visible para los visitantes.
            </p>

            <div class="modal-form-footer">
              <button type="button" id="tribunal-delete-cancel" class="btn btn-secondary">Cancelar</button>
              <button type="button" id="tribunal-delete-confirm" class="btn btn-danger">
                <span>🗑️ Sí, quitar registro</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    modal = document.getElementById('tribunal-delete-modal');

    const closeDelete = () => this.closeDeleteConfirmModal();
    document.getElementById('tribunal-delete-close')?.addEventListener('click', closeDelete);
    document.getElementById('tribunal-delete-cancel')?.addEventListener('click', closeDelete);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeDelete();
    });

    document.getElementById('tribunal-delete-confirm')?.addEventListener('click', async () => {
      await this.executeDeleteTribunal();
    });

    return modal;
  }

  static openDeleteConfirmModal(tribunal) {
    if (!auth.isAdmin() || !tribunal) return;

    const modal = this.ensureDeleteModalDOM();
    if (!modal) return;

    this.state.deletingTribunal = tribunal;
    const nameEl = document.getElementById('tribunal-delete-name');
    if (nameEl) nameEl.textContent = tribunal.nombre || 'este registro';

    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  static closeDeleteConfirmModal() {
    const modal = document.getElementById('tribunal-delete-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }
    this.state.deletingTribunal = null;
  }

  static async executeDeleteTribunal() {
    if (!auth.isAdmin() || !this.state.deletingTribunal) return;

    const target = this.state.deletingTribunal;
    const confirmBtn = document.getElementById('tribunal-delete-confirm');

    try {
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = '<span>⏳ Eliminando...</span>';
      }

      await db.deleteTribunal(target.id);
      this.closeDeleteConfirmModal();
      window.showToast?.(`"${target.nombre}" eliminado correctamente.`, 'info');

      await this.refreshAfterMutation();
    } catch (err) {
      console.error('[Tribunales] Error al eliminar tribunal:', err);
      window.showToast?.(`Error al quitar registro: ${err?.message || 'Error desconocido'}`, 'error');
    } finally {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = '<span>🗑️ Sí, quitar registro</span>';
      }
    }
  }
}
