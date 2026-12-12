/**
 * tribunales.js - Módulo de Ubicaciones de Tribunales
 * Conectado a la tabla 'tribunales' de Supabase (id, nombre, materia, direccion, maps_url, embed_url, created_at).
 * - Vista pública: buscador, filtros por materia, tarjetas con iframe de Google Maps y botón de ruta.
 * - Vista admin (solo con sesión activa en Supabase Auth): botón "+ Agregar tribunal",
 *   botones "Editar" y "Quitar" en cada tarjeta, y extracción inteligente de URL desde <iframe>.
 */

import { db } from './db.js';
import { auth } from './auth.js';

export const DEFAULT_MATERIAS_TRIBUNALES = [
  'Civil y Familiar',
  'Penal',
  'Laboral',
  'Federal / Amparo',
  'Administrativo'
];

/**
 * Normaliza cadenas para búsqueda y comparación sin acentos ni mayúsculas.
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
 * Valida y normaliza una URL HTTP/HTTPS segura para enlaces o iframes.
 */
function sanitizeHttpUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return '';

  // Si comienza con www. o maps.google, anteponer https://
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
 * Devuelve una clase de acento visual coherente con la paleta del sitio según la materia.
 */
function getMateriaBadgeClass(materia) {
  const norm = normalizeText(materia);
  if (norm.includes('civil') || norm.includes('familiar')) return 'tribunal-badge-civil';
  if (norm.includes('penal')) return 'tribunal-badge-penal';
  if (norm.includes('laboral')) return 'tribunal-badge-laboral';
  if (norm.includes('federal') || norm.includes('amparo')) return 'tribunal-badge-federal';
  if (norm.includes('administrativo') || norm.includes('fiscal')) return 'tribunal-badge-admin';
  return 'tribunal-badge-default';
}

export class TribunalesManager {
  static state = {
    tribunales: [],
    isLoading: false,
    error: null,
    searchQuery: '',
    selectedMateria: 'all',
    editingId: null,
    deletingTribunal: null,
    container: null
  };

  static init() {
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
   * Renderiza la vista completa "Ubicaciones de Tribunales" dentro del contenedor principal.
   */
  static async render(container, { preserveFocus = false } = {}) {
    if (!container) return;
    this.state.container = container;

    const isAdmin = auth.isAdmin();

    // Asegurar que visitantes sin sesión nunca tengan modales de admin en el DOM
    if (!isAdmin) {
      this.unmountAdminModals();
    }

    // Si el usuario está escribiendo en el buscador y llegó un evento en vivo, solo refrescar datos + grid
    if (preserveFocus) {
      const searchInput = document.getElementById('tribunales-search-input');
      if (searchInput && document.activeElement === searchInput) {
        await this.loadData();
        this.updateFilterChipsAndGrid();
        return;
      }
    }

    // Mostrar esqueleto/estructura inicial con estado de carga
    this.state.isLoading = true;
    this.state.error = null;
    this.renderShell(container);

    // Cargar datos reales desde la tabla 'tribunales' en Supabase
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
   * Construye la lista de botones de filtro por materia combinando
   * las materias estándar y cualquier materia adicional presente en Supabase.
   */
  static getAvailableMaterias() {
    const seen = new Set();
    const result = [];

    const addIfUnique = (label) => {
      const clean = String(label || '').trim();
      if (!clean) return;
      const key = normalizeText(clean);
      if (!seen.has(key)) {
        seen.add(key);
        result.push(clean);
      }
    };

    DEFAULT_MATERIAS_TRIBUNALES.forEach(addIfUnique);
    this.state.tribunales.forEach(t => addIfUnique(t.materia));

    return result;
  }

  /**
   * Filtra los tribunales cargados según la barra de búsqueda (nombre o dirección) y materia activa.
   */
  static getFilteredTribunales() {
    const queryNorm = normalizeText(this.state.searchQuery);
    const materiaNorm = normalizeText(this.state.selectedMateria);

    return this.state.tribunales.filter(t => {
      if (this.state.selectedMateria !== 'all') {
        const tMatNorm = normalizeText(t.materia);
        if (tMatNorm !== materiaNorm) return false;
      }

      if (queryNorm) {
        const nombreNorm = normalizeText(t.nombre);
        const dirNorm = normalizeText(t.direccion);
        const matNorm = normalizeText(t.materia);
        if (!nombreNorm.includes(queryNorm) && !dirNorm.includes(queryNorm) && !matNorm.includes(queryNorm)) {
          return false;
        }
      }

      return true;
    });
  }

  /**
   * Renderiza toda la sección "Ubicaciones de Tribunales".
   */
  static renderShell(container) {
    const isAdmin = auth.isAdmin();
    const materias = this.getAvailableMaterias();
    const filtered = this.getFilteredTribunales();
    const hasActiveFilters = Boolean(this.state.searchQuery.trim()) || this.state.selectedMateria !== 'all';

    container.innerHTML = `
      <div class="container tribunales-page" style="padding-top: 2rem;">
        <!-- Encabezado de Sección -->
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🏛️ Ubicaciones de Tribunales</h2>
            <p class="section-subtitle">
              Directorio interactivo de juzgados y tribunales con mapa integrado y acceso directo a rutas en Google Maps.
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

        <!-- Buscador y Filtros por Materia -->
        <div class="search-widget-container tribunales-search-box">
          <div class="search-input-wrap" style="margin-bottom: 0;">
            <span class="search-icon-inside">🔍</span>
            <input
              type="text"
              id="tribunales-search-input"
              class="main-search-input"
              value="${escapeHtml(this.state.searchQuery)}"
              placeholder="Buscar tribunal por nombre o dirección (ej. Juzgado Familiar, Ciudad Judicial, Zaragoza)..."
              autocomplete="off"
            >
          </div>

          <div class="filter-chips-row tribunales-filter-row" id="tribunales-materia-filters" role="group" aria-label="Filtrar tribunales por materia">
            <span class="filter-chips-label">Materia:</span>
            <button
              type="button"
              class="chip-btn ${this.state.selectedMateria === 'all' ? 'active' : ''}"
              data-tribunal-materia="all"
            >
              Todos
            </button>
            ${materias.map(mat => {
              const isActive = normalizeText(this.state.selectedMateria) === normalizeText(mat);
              return `
                <button
                  type="button"
                  class="chip-btn ${isActive ? 'active' : ''}"
                  data-tribunal-materia="${escapeHtml(mat)}"
                >
                  ${escapeHtml(mat)}
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <!-- Barra de resumen / conteo -->
        <div class="tribunales-status-bar">
          <span class="tribunales-count-text" id="tribunales-results-summary">
            ${this.state.isLoading
              ? 'Consultando ubicaciones en Supabase...'
              : `Mostrando <strong>${filtered.length}</strong> ${filtered.length === 1 ? 'tribunal' : 'tribunales'}${this.state.selectedMateria !== 'all' ? ` en <strong>${escapeHtml(this.state.selectedMateria)}</strong>` : ''}`
            }
          </span>
          <button
            type="button"
            id="btn-clear-tribunales-filters"
            class="btn btn-secondary btn-sm ${hasActiveFilters ? '' : 'hidden'}"
          >
            ✕ Limpiar filtros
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
            <strong>No fue posible cargar los tribunales</strong>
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
          <h3>Aún no hay tribunales registrados</h3>
          <p>
            ${isAdmin
              ? 'Utiliza el botón "+ Agregar tribunal" para registrar la primera ubicación en Supabase.'
              : 'Próximamente se publicarán las ubicaciones oficiales de los tribunales.'}
          </p>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        <div class="tribunales-state-card">
          <span class="tribunales-state-icon">🔍</span>
          <h3>Sin resultados para tu búsqueda</h3>
          <p>No se encontraron tribunales que coincidan con los filtros seleccionados.</p>
          <button type="button" class="btn btn-outline btn-sm" id="btn-empty-reset-filters" style="margin-top: 1rem;">
            Ver todos los tribunales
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
   * Genera el HTML de una tarjeta individual de tribunal.
   * Visitantes sin sesión NO reciben ningún botón de editar o quitar en el DOM.
   */
  static renderTribunalCardHTML(tribunal, isAdmin) {
    const safeId = escapeHtml(String(tribunal.id ?? ''));
    const safeNombre = escapeHtml(tribunal.nombre || 'Tribunal sin nombre');
    const safeMateria = escapeHtml(tribunal.materia || 'General');
    const safeDireccion = escapeHtml(tribunal.direccion || 'Dirección no especificada');
    const safeEmbedUrl = sanitizeHttpUrl(tribunal.embed_url);
    const safeMapsUrl = sanitizeHttpUrl(tribunal.maps_url);
    const badgeClass = getMateriaBadgeClass(tribunal.materia);

    return `
      <article class="tribunal-card" data-tribunal-id="${safeId}">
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

        <!-- Abajo: Etiqueta de materia, nombre, dirección y botón de ruta -->
        <div class="tribunal-card-body">
          <div class="tribunal-card-meta">
            <span class="tribunal-materia-badge ${badgeClass}">${safeMateria}</span>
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
                  title="Editar datos del tribunal"
                >
                  ✏️ Editar
                </button>
                <button
                  type="button"
                  class="btn btn-danger btn-sm tribunal-btn-delete"
                  data-tribunal-delete="${safeId}"
                  title="Quitar este tribunal de Supabase"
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
   * Actualiza únicamente los botones de filtro y la cuadrícula sin recrear el input de búsqueda.
   */
  static updateFilterChipsAndGrid() {
    const filtered = this.getFilteredTribunales();
    const hasActiveFilters = Boolean(this.state.searchQuery.trim()) || this.state.selectedMateria !== 'all';

    // Actualizar botones activos
    document.querySelectorAll('[data-tribunal-materia]').forEach(btn => {
      const val = btn.getAttribute('data-tribunal-materia');
      const isActive = val === 'all'
        ? this.state.selectedMateria === 'all'
        : normalizeText(val) === normalizeText(this.state.selectedMateria);
      btn.classList.toggle('active', isActive);
    });

    // Actualizar resumen
    const summaryEl = document.getElementById('tribunales-results-summary');
    if (summaryEl) {
      summaryEl.innerHTML = `Mostrando <strong>${filtered.length}</strong> ${filtered.length === 1 ? 'tribunal' : 'tribunales'}${this.state.selectedMateria !== 'all' ? ` en <strong>${escapeHtml(this.state.selectedMateria)}</strong>` : ''}`;
    }

    // Mostrar u ocultar botón de limpiar filtros
    const clearBtn = document.getElementById('btn-clear-tribunales-filters');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !hasActiveFilters);
    }

    // Actualizar grid
    const gridContainer = document.getElementById('tribunales-grid-container');
    if (gridContainer) {
      gridContainer.innerHTML = this.renderGridContentHTML(filtered);
      this.bindGridActionEvents();
    }
  }

  /**
   * Vincula los eventos de búsqueda, filtros y botón de agregar (si es admin).
   */
  static bindViewEvents() {
    const searchInput = document.getElementById('tribunales-search-input');
    searchInput?.addEventListener('input', (e) => {
      this.state.searchQuery = e.target.value;
      this.updateFilterChipsAndGrid();
    });

    document.querySelectorAll('[data-tribunal-materia]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.state.selectedMateria = btn.getAttribute('data-tribunal-materia') || 'all';
        this.updateFilterChipsAndGrid();
      });
    });

    document.getElementById('btn-clear-tribunales-filters')?.addEventListener('click', () => {
      this.resetFilters();
    });

    // Botón "+ Agregar tribunal" (solo existe en DOM cuando hay sesión activa)
    document.getElementById('btn-add-tribunal')?.addEventListener('click', () => {
      if (!auth.isAdmin()) return;
      this.openCreateModal();
    });

    this.bindGridActionEvents();
  }

  /**
   * Vincula eventos dentro del grid (reintentar, limpiar filtros, y editar/quitar solo si es admin).
   */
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
    this.state.searchQuery = '';
    this.state.selectedMateria = 'all';
    const searchInput = document.getElementById('tribunales-search-input');
    if (searchInput) searchInput.value = '';
    this.updateFilterChipsAndGrid();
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
                Registra un juzgado o tribunal en la base de datos de Supabase.
              </p>
            </div>
            <button type="button" id="tribunal-modal-close" class="btn-close-modal" aria-label="Cerrar modal">✕</button>
          </div>

          <form id="tribunal-admin-form" class="modal-form-body" novalidate>
            <div class="login-error-msg" id="tribunal-form-error"></div>

            <div class="form-grid">
              <div class="form-group full-width">
                <label for="tribunal-input-nombre" class="form-label">
                  Nombre del Tribunal <span class="req">*</span>
                </label>
                <input
                  type="text"
                  id="tribunal-input-nombre"
                  class="form-input"
                  placeholder="Ej: Tribunal Superior de Justicia del Estado de Durango"
                  required
                >
              </div>

              <div class="form-group">
                <label for="tribunal-input-materia" class="form-label">
                  Materia <span class="req">*</span>
                </label>
                <select id="tribunal-input-materia" class="form-select" required>
                  <option value="">Selecciona una materia...</option>
                  ${DEFAULT_MATERIAS_TRIBUNALES.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('')}
                  <option value="Mercantil">Mercantil</option>
                  <option value="__custom__">Otra (especificar)...</option>
                </select>
              </div>

              <div class="form-group hidden" id="tribunal-custom-materia-group">
                <label for="tribunal-input-materia-custom" class="form-label">
                  Especificar Materia <span class="req">*</span>
                </label>
                <input
                  type="text"
                  id="tribunal-input-materia-custom"
                  class="form-input"
                  placeholder="Ej: Electoral, Agrario, Mercantil..."
                >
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
                <span>Guardar Tribunal</span>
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

    // Mostrar/ocultar campo de materia personalizada
    const materiaSelect = document.getElementById('tribunal-input-materia');
    const customGroup = document.getElementById('tribunal-custom-materia-group');
    const customInput = document.getElementById('tribunal-input-materia-custom');
    materiaSelect?.addEventListener('change', () => {
      const isCustom = materiaSelect.value === '__custom__';
      customGroup?.classList.toggle('hidden', !isCustom);
      if (isCustom) {
        customInput?.focus();
      } else if (customInput) {
        customInput.value = '';
      }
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
    document.getElementById('tribunal-modal-subtitle').textContent = 'Completa los datos para publicar una nueva ubicación en Supabase.';
    document.getElementById('tribunal-btn-submit').innerHTML = '<span>💾 Guardar Tribunal</span>';
    document.getElementById('tribunal-custom-materia-group')?.classList.add('hidden');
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
    document.getElementById('tribunal-modal-title').textContent = 'Editar Tribunal';
    document.getElementById('tribunal-modal-subtitle').textContent = 'Actualiza los datos o mapa de esta ubicación en Supabase.';
    document.getElementById('tribunal-btn-submit').innerHTML = '<span>💾 Guardar Cambios</span>';
    this.clearFormFeedback();

    document.getElementById('tribunal-input-nombre').value = tribunal.nombre || '';
    document.getElementById('tribunal-input-direccion').value = tribunal.direccion || '';
    document.getElementById('tribunal-input-maps-url').value = tribunal.maps_url || '';
    document.getElementById('tribunal-input-embed-url').value = tribunal.embed_url || '';

    // Seleccionar materia existente o activar campo personalizado
    const materiaSelect = document.getElementById('tribunal-input-materia');
    const customGroup = document.getElementById('tribunal-custom-materia-group');
    const customInput = document.getElementById('tribunal-input-materia-custom');

    const options = Array.from(materiaSelect.options);
    const matchOption = options.find(
      opt => opt.value && opt.value !== '__custom__' && normalizeText(opt.value) === normalizeText(tribunal.materia)
    );

    if (matchOption) {
      materiaSelect.value = matchOption.value;
      customGroup?.classList.add('hidden');
      if (customInput) customInput.value = '';
    } else if (tribunal.materia) {
      materiaSelect.value = '__custom__';
      customGroup?.classList.remove('hidden');
      if (customInput) customInput.value = tribunal.materia;
    }

    // Mostrar vista previa del mapa actual si existe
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
    const materiaSelectVal = document.getElementById('tribunal-input-materia')?.value || '';
    const materiaCustomVal = document.getElementById('tribunal-input-materia-custom')?.value.trim() || '';
    const materia = materiaSelectVal === '__custom__' ? materiaCustomVal : materiaSelectVal.trim();
    const direccion = document.getElementById('tribunal-input-direccion')?.value.trim() || '';
    const rawMapsUrl = document.getElementById('tribunal-input-maps-url')?.value.trim() || '';
    const rawEmbedInput = document.getElementById('tribunal-input-embed-url')?.value.trim() || '';

    // Extracción inteligente garantizada antes de guardar en Supabase
    const cleanEmbedUrl = extractEmbedUrl(rawEmbedInput);
    const mapsUrl = sanitizeHttpUrl(rawMapsUrl);
    const embedUrl = sanitizeHttpUrl(cleanEmbedUrl);

    if (!nombre) {
      this.showFormError('Por favor ingresa el nombre del tribunal.');
      return;
    }
    if (!materia) {
      this.showFormError('Por favor selecciona o especifica la materia del tribunal.');
      return;
    }
    if (!direccion) {
      this.showFormError('Por favor ingresa la dirección del tribunal.');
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
        materia,
        direccion,
        maps_url: mapsUrl,
        embed_url: embedUrl
      };

      if (isEditing) {
        await db.updateTribunal(this.state.editingId, payload);
        window.showToast?.(`Tribunal "${nombre}" actualizado correctamente.`, 'success');
      } else {
        await db.addTribunal(payload);
        // Asegurar que el nuevo tribunal recién creado sea visible inmediatamente
        if (this.state.selectedMateria !== 'all' && normalizeText(this.state.selectedMateria) !== normalizeText(materia)) {
          this.state.selectedMateria = 'all';
        }
        window.showToast?.(`Tribunal "${nombre}" agregado correctamente.`, 'success');
      }

      this.closeFormModal();
      await this.loadData();
      if (this.state.container) {
        this.renderShell(this.state.container);
      }
    } catch (err) {
      console.error('[Tribunales] Error al guardar:', err);
      this.showFormError(err?.message || 'Error al guardar en Supabase. Verifica tu sesión y permisos.');
      window.showToast?.('No se pudo guardar el tribunal en Supabase.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = isEditing ? '<span>💾 Guardar Cambios</span>' : '<span>💾 Guardar Tribunal</span>';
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
              <h2 class="viewer-title">Quitar Tribunal</h2>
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
                <span>🗑️ Sí, quitar tribunal</span>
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
    if (nameEl) nameEl.textContent = tribunal.nombre || 'este tribunal';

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
      window.showToast?.(`Tribunal "${target.nombre}" eliminado correctamente.`, 'info');

      await this.loadData();
      if (this.state.container) {
        this.renderShell(this.state.container);
      }
    } catch (err) {
      console.error('[Tribunales] Error al eliminar tribunal:', err);
      window.showToast?.(`Error al quitar tribunal: ${err?.message || 'Error desconocido'}`, 'error');
    } finally {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = '<span>🗑️ Sí, quitar tribunal</span>';
      }
    }
  }
}
