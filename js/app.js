/**
 * app.js - Coordinador Principal y Enrutador de la Biblioteca Jurídica Universitaria
 * Gestiona las 10 secciones principales, vistas dinámicas, autenticación y eventos.
 */

import { db } from './db.js';
import { auth } from './auth.js';
import { LegalSearchEngine } from './search.js';
import { DocumentViewer } from './pdf-viewer.js';
import { StudentManager } from './student.js';
import { AdminManager } from './admin.js';
import { TribunalesManager } from './tribunales.js';
import { StudentContributionManager } from './student-contributions.js';
import { OFFICIAL_SOURCES } from './data-seed.js';

class LegalLibraryApp {
  constructor() {
    this.currentView = 'inicio';
    this.hasInitializedView = false;
    this.currentSubjectFilter = 'all';
    this.currentAdminTab = 'review-queue';
    this.searchFilters = {
      query: '',
      subjectId: 'all',
      docType: 'all',
      verificationStatus: 'all',
      level: 'all',
      sortBy: 'recent'
    };
  }

  async init() {
    // 0. Limpiar datos obsoletos del localStorage (materias/documentos estáticos)
    this.clearObsoleteLocalStorage();

    // 1. Inicializar submódulos
    DocumentViewer.init();
    StudentManager.init();
    AdminManager.init();
    TribunalesManager.init();
    StudentContributionManager.init();

    // 2. Sistema global de Toasts
    this.setupToastSystem();

    // 3. Esperar restauración inicial de sesión de Supabase Auth
    await auth.ready;

    // 4. Vincular navegación y eventos
    this.bindNavigationEvents();
    this.bindAdminAuth();
    this.bindGlobalEvents();

    // 5. Cargar vista inicial (soporta /admin y #hashes)
    const cleanPathname = window.location.pathname.replace(/\/+$/, '');
    const isAdminRoute = /\/admin$/i.test(cleanPathname);
    const hash = window.location.hash.replace('#', '') || (isAdminRoute ? 'admin' : 'inicio');
    this.hasInitializedView = true;
    await this.navigate(hash);
  }

  /**
   * Elimina del localStorage del navegador cualquier dato estático sembrado
   * por versiones anteriores de la app. A partir de ahora la fuente única
   * de verdad para documentos y materias es la base de datos Supabase.
   */
  clearObsoleteLocalStorage() {
    const keysToRemove = [
      'bju_documents',
      'bju_subjects',
      'bju_db_seeded'
    ];
    keysToRemove.forEach(key => {
      if (localStorage.getItem(key) !== null) {
        localStorage.removeItem(key);
        console.info(`[Sincronización] Clave obsoleta eliminada del localStorage: "${key}"`);
      }
    });
  }


  setupToastSystem() {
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
      
      let icon = 'ℹ️';
      if (type === 'success') icon = '✅';
      if (type === 'error') icon = '❌';
      if (type === 'warning') icon = '⚠️';

      toast.innerHTML = `<span>${icon}</span> <div>${message}</div>`;
      container.appendChild(toast);

      setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(100%)';
        toast.style.transition = 'all 0.3s ease';
        setTimeout(() => toast.remove(), 300);
      }, 4000);
    };
  }

  bindNavigationEvents() {
    // Enlaces de navegación con atributo data-view
    document.querySelectorAll('[data-view]').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const targetView = link.getAttribute('data-view');
        this.navigate(targetView);
      });
    });

    // Mobile Hamburger
    const mobileBtn = document.getElementById('mobile-menu-toggle');
    const navMenu = document.getElementById('main-nav-menu');
    mobileBtn?.addEventListener('click', () => {
      navMenu?.classList.toggle('mobile-open');
    });

    // Botón de Subir PDF en el header
    document.getElementById('btn-header-upload')?.addEventListener('click', () => {
      StudentManager.open();
    });

    // Hash change listener para historial del navegador
    window.addEventListener('hashchange', () => {
      const hash = window.location.hash.replace('#', '') || 'inicio';
      if (hash !== this.currentView) {
        this.navigate(hash);
      }
    });
  }

  bindAdminAuth() {
    this.createAdminLoginModalDOM();

    const loginTriggerBtn = document.getElementById('btn-admin-login-trigger');
    const logoutBtn = document.getElementById('btn-admin-logout');
    const adminSessionPill = document.getElementById('admin-session-pill');
    const adminUserEmail = document.getElementById('admin-user-email');
    const adminNavLi = document.getElementById('nav-item-admin');
    const uploadNavLi = document.getElementById('nav-item-upload');

    // Escuchar cambios de autenticación en Supabase Auth
    auth.onAuthStateChanged((user) => {
      const isAdmin = auth.isAdmin();

      if (loginTriggerBtn) loginTriggerBtn.classList.toggle('hidden', isAdmin);
      if (adminSessionPill) adminSessionPill.classList.toggle('hidden', !isAdmin);
      if (adminUserEmail) adminUserEmail.textContent = user.email ? `⚖️ ${user.email}` : '⚖️ Admin';
      if (adminNavLi) adminNavLi.style.display = isAdmin ? 'flex' : 'none';
      if (uploadNavLi) uploadNavLi.style.display = isAdmin ? 'flex' : 'none';
      document.getElementById('main-nav-menu')?.classList.toggle('has-admin-nav', isAdmin);

      // Refrescar vista actual para reflejar permisos (solo después del primer render)
      if (this.hasInitializedView) {
        this.renderCurrentView();
      }
    });

    // Abrir modal de Login
    loginTriggerBtn?.addEventListener('click', () => {
      this.openAdminLoginModal();
    });

    window.addEventListener('openAdminLoginModal', () => {
      this.openAdminLoginModal();
    });

    // Cerrar Sesión
    logoutBtn?.addEventListener('click', async () => {
      await auth.logout();
      window.showToast('Sesión de administrador finalizada correctamente.', 'info');
      if (this.currentView === 'admin') {
        this.renderCurrentView();
      }
    });
  }

  createAdminLoginModalDOM() {
    if (document.getElementById('admin-login-modal')) return;

    const modalHTML = `
      <div id="admin-login-modal" class="viewer-modal-backdrop" aria-hidden="true">
        <div class="viewer-modal-dialog login-modal-dialog">
          <div class="viewer-modal-header">
            <div class="viewer-header-info">
              <span class="badge badge-admin">🔐 Autenticación Supabase</span>
              <h2 class="viewer-title">Acceso Administrativo</h2>
              <p class="modal-subtitle">Panel exclusivo para administradores y docentes autorizados.</p>
            </div>
            <button id="login-modal-close" class="btn-close-modal">✕</button>
          </div>

          <form id="admin-login-form" class="modal-form-body">
            <div class="login-error-msg" id="login-error-msg"></div>

            <div class="form-grid">
              <div class="form-group full-width">
                <label for="login-email" class="form-label">Correo Electrónico <span class="req">*</span></label>
                <input type="email" id="login-email" class="form-input" placeholder="admin@derecho.edu.mx" required autocomplete="username">
              </div>

              <div class="form-group full-width">
                <label for="login-password" class="form-label">Contraseña <span class="req">*</span></label>
                <input type="password" id="login-password" class="form-input" placeholder="••••••••" required autocomplete="current-password">
              </div>
            </div>

            <div class="alert alert-info" style="margin-top: 1rem; font-size: 0.82rem;">
              <span class="alert-icon">ℹ️</span>
              <div class="alert-content">
                <strong>Estudiantes y Visitantes:</strong>
                <p>No necesitan iniciar sesión para consultar leyes, jurisprudencias, formatos o descargar archivos PDF.</p>
              </div>
            </div>

            <div class="modal-form-footer">
              <button type="button" id="login-btn-cancel" class="btn btn-secondary">Cancelar</button>
              <button type="submit" id="login-btn-submit" class="btn btn-gold">
                <span>🔓 Iniciar Sesión</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);

    // Eventos del modal de login
    const modal = document.getElementById('admin-login-modal');
    const closeBtn = document.getElementById('login-modal-close');
    const cancelBtn = document.getElementById('login-btn-cancel');
    const form = document.getElementById('admin-login-form');

    const closeModal = () => this.closeAdminLoginModal();
    closeBtn?.addEventListener('click', closeModal);
    cancelBtn?.addEventListener('click', closeModal);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.handleAdminLoginSubmit();
    });
  }

  openAdminLoginModal() {
    const modal = document.getElementById('admin-login-modal');
    const errorEl = document.getElementById('login-error-msg');
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.remove('visible');
    }
    if (modal) {
      modal.classList.add('active');
      modal.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
      setTimeout(() => document.getElementById('login-email')?.focus(), 100);
    }
  }

  closeAdminLoginModal() {
    const modal = document.getElementById('admin-login-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
      document.getElementById('admin-login-form')?.reset();
    }
  }

  async handleAdminLoginSubmit() {
    const email = document.getElementById('login-email')?.value.trim();
    const password = document.getElementById('login-password')?.value;
    const errorEl = document.getElementById('login-error-msg');
    const submitBtn = document.getElementById('login-btn-submit');

    if (!email || !password) {
      if (errorEl) {
        errorEl.textContent = 'Por favor ingresa tu correo y contraseña.';
        errorEl.classList.add('visible');
      }
      return;
    }

    try {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>⏳ Autenticando...</span>';
      }
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.remove('visible');
      }

      await auth.login(email, password);

      this.closeAdminLoginModal();
      window.showToast('¡Sesión de administrador iniciada con éxito!', 'success');
      if (this.currentView === 'tribunales') {
        await this.renderCurrentView();
      } else {
        this.navigate('admin');
      }
    } catch (err) {
      console.error('Fallo de inicio de sesión:', err);
      if (errorEl) {
        errorEl.textContent = err.message || 'Credenciales inválidas. Verifica tu correo y contraseña.';
        errorEl.classList.add('visible');
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>🔓 Iniciar Sesión</span>';
      }
    }
  }

  bindGlobalEvents() {
    // 1. Activar sincronización en tiempo real con Supabase Realtime
    this.setupRealtimeSync();

    // 2. Escuchar eventos globales de cambios
    window.addEventListener('databaseChanged', (e) => {
      this.handleDatabaseChanged(e?.detail);
    });

    window.addEventListener('documentAdded', () => {
      this.renderCurrentView();
    });
  }

  /**
   * Conecta con Supabase Realtime en el canal 'schema-db-changes'.
   * Cada vez que se detecte un cambio en 'documentos' o 'materias',
   * la vista activa se vuelve a dibujar en pantalla en vivo.
   */
  setupRealtimeSync() {
    // db.subscribeToRealtime ya dispara el evento global 'databaseChanged',
    // escuchado en bindGlobalEvents() para evitar doble renderizado.
    db.subscribeToRealtime((change) => {
      console.log('⚡ [Realtime Live Sync] Cambio recibido en vivo:', change?.table, change?.eventType);
    });
  }

  /**
   * Maneja la actualización reactiva de la interfaz ante un cambio en la base de datos.
   */
  async handleDatabaseChanged(detail = {}) {
    // Si el modal de subida está abierto, refrescar su selector de materias
    const uploadModal = document.getElementById('student-upload-modal');
    if (uploadModal && uploadModal.classList.contains('active')) {
      await StudentManager.refreshSubjects();
    }

    // Si el usuario está en el buscador y escribiendo activamente, actualizamos los resultados sin perder foco
    if (this.currentView === 'buscador') {
      const activeInput = document.getElementById('search-query-input');
      if (activeInput && document.activeElement === activeInput) {
        await this.refreshBuscadorResultsOnly();
        return;
      }
    }

    // Si el usuario está en Ubicaciones de Tribunales, solo refrescar ante cambios en tribunales (o globales)
    if (this.currentView === 'tribunales') {
      if (!detail?.table || detail.table === 'tribunales') {
        const container = document.getElementById('app-main-content');
        await TribunalesManager.render(container);
      }
      return;
    }

    // Re-renderizar la vista activa para dibujar documentos y materias en tiempo real
    await this.renderCurrentView();
  }

  /**
   * Actualiza el grid de resultados y el selector de materias del buscador manteniendo el foco del input
   */
  async refreshBuscadorResultsOnly() {
    const allDocs = await db.getAllDocuments();
    const subjects = await db.getAllSubjects();

    // Actualizar el selector de materias si existe en el DOM
    const filterMateriaSelect = document.getElementById('filter-materia');
    if (filterMateriaSelect) {
      const currentSelected = filterMateriaSelect.value;
      filterMateriaSelect.innerHTML = `
        <option value="all">📁 Todas las Materias</option>
        ${subjects.map(s => `<option value="${s.id}" ${currentSelected === s.id ? 'selected' : ''}>${s.name || s.nombre}</option>`).join('')}
      `;
    }

    const queryInput = document.getElementById('search-query-input');
    if (queryInput) {
      this.searchFilters.query = queryInput.value;
    }
    const filteredDocs = LegalSearchEngine.filterDocuments(allDocs, {
      ...this.searchFilters,
      allowPending: auth.isAdmin()
    });
    const resultsGrid = document.getElementById('search-results-grid');
    const resultsCount = document.getElementById('results-count');

    if (resultsCount) resultsCount.textContent = filteredDocs.length;
    if (resultsGrid) {
      resultsGrid.innerHTML = filteredDocs.length > 0 
        ? filteredDocs.map(doc => this.renderDocumentCardHTML(doc)).join('')
        : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No se encontraron documentos con los criterios de búsqueda especificados.</p></div>';
      this.bindCardActions();
    }
  }

  async navigate(viewName, params = {}) {
    this.currentView = viewName;
    window.location.hash = viewName;

    // Cerrar menú móvil si está abierto
    document.getElementById('main-nav-menu')?.classList.remove('mobile-open');

    // Actualizar clase activa en enlaces
    document.querySelectorAll('.nav-link').forEach(link => {
      const isTarget = link.getAttribute('data-view') === viewName;
      link.classList.toggle('active', isTarget);
    });

    // Renderizar la vista correspondiente
    await this.renderCurrentView(params);

    // Scroll al inicio
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async renderCurrentView(params = {}) {
    const container = document.getElementById('app-main-content');
    if (!container) return;

    switch (this.currentView) {
      case 'inicio':
        await this.renderInicio(container);
        break;
      case 'materias':
        await this.renderMaterias(container, params.subjectId);
        break;
      case 'buscador':
        await this.renderBuscador(container);
        break;
      case 'leyes':
        await this.renderLeyes(container);
        break;
      case 'jurisprudencia':
        await this.renderJurisprudencia(container);
        break;
      case 'apuntes':
        await this.renderApuntes(container);
        break;
      case 'formatos':
        await this.renderFormatos(container);
        break;
      case 'estudiantes':
        await this.renderEstudiantes(container);
        break;
      case 'tribunales':
        await TribunalesManager.render(container);
        break;
      case 'fuentes':
        await this.renderFuentes(container);
        break;
      case 'acerca':
        await this.renderAcerca(container);
        break;
      case 'admin':
        if (auth.isAdmin()) {
          await this.renderAdminDashboard(container);
        } else {
          this.renderAdminLoginView(container);
        }
        break;
      default:
        await this.renderInicio(container);
        break;
    }
  }

  /* ==========================================================================
     VISTA 1: INICIO
     ========================================================================== */
  async renderInicio(container) {
    const [allDocs, subjects] = await Promise.all([
      db.getAllDocuments(),
      db.getAllSubjects()
    ]);

    // Excluir documentos pendientes de revisión o rechazados en la vista pública de Inicio
    const publicDocs = allDocs.filter(d => db.isPublicDocument(d));
    const activeSubjectsCount = db.countActiveSubjects(subjects, publicDocs);
    const verifiedCount = publicDocs.filter(d => db.isVerifiedDocument(d)).length;
    const publicUploadsCount = publicDocs.filter(d => d.docType.includes('Estudiante') || d.studentSubmitter || d.isSupabase).length;

    // Documentos destacados y verificados (solo públicos)
    const verifiedDocs = publicDocs
      .filter(d => db.isVerifiedDocument(d) || d.featured)
      .slice(0, 6);

    container.innerHTML = `
      <!-- HERO BANNER -->
      <section class="hero-section">
        <div class="container hero-grid">
          <div class="hero-badge">🏛️ Repositorio Académico y Normativo Oficial</div>
          <h1 class="hero-title">
            Biblioteca Jurídica Universitaria
            <span class="gold-accent">Facultad de Derecho</span>
          </h1>
          <p class="hero-subtitle">
            Plataforma moderna de consulta, normatividad federal y estatal de Durango, jurisprudencia de la SCJN, formatos prácticos y repositorio colaborativo para estudiantes de Derecho.
          </p>

          <div class="hero-actions" style="display: flex; gap: 1rem; justify-content: center; flex-wrap: wrap;">
            <button class="btn btn-gold btn-lg" id="btn-hero-explore">
              <span>🔍 Explorar Biblioteca</span>
            </button>
            ${auth.isAdmin() ? `
              <button class="btn btn-outline btn-lg" style="color: white; border-color: rgba(255,255,255,0.4);" id="btn-hero-upload">
                <span>📤 Subir PDF a Supabase</span>
              </button>
            ` : `
              <button class="btn btn-outline btn-lg" style="color: white; border-color: rgba(255,255,255,0.4);" id="btn-hero-leyes">
                <span>📜 Leyes y Códigos</span>
              </button>
            `}
          </div>

          <!-- Métricas del Hero (calculadas dinámicamente sobre registros públicos y materias activas) -->
          <div class="hero-quick-stats">
            <div class="stat-pill">
              <span class="stat-num" id="inicio-stat-docs">${publicDocs.length}</span>
              <span class="stat-label">Documentos</span>
            </div>
            <div class="stat-pill">
              <span class="stat-num" id="inicio-stat-verified">${verifiedCount}</span>
              <span class="stat-label">🛡️ Verificados</span>
            </div>
            <div class="stat-pill">
              <span class="stat-num" id="inicio-stat-materias">${activeSubjectsCount}</span>
              <span class="stat-label">Materias</span>
            </div>
            <div class="stat-pill">
              <span class="stat-num" id="inicio-stat-uploads">${publicUploadsCount}</span>
              <span class="stat-label">Aportes Supabase</span>
            </div>
          </div>
        </div>
      </section>

      <!-- BUSCADOR RÁPIDO INTERACTIVO -->
      <div class="container">
        <div class="search-widget-container">
          <div class="search-input-wrap">
            <span class="search-icon-inside">🔍</span>
            <input type="text" id="home-quick-search" class="main-search-input" placeholder="Buscar por nombre de ley, constitución, materia, autor o palabras clave (ej: CPEUM, Durango, Amparo, Obligaciones)...">
          </div>
          <div class="filter-chips-row">
            <span class="filter-chips-label">Accesos rápidos:</span>
            <button class="chip-btn" data-search="Constitución">📜 CPEUM y Durango</button>
            <button class="chip-btn" data-search="Código">⚖️ Códigos Penales y Civiles</button>
            <button class="chip-btn" data-search="Amparo">🛡️ Juicio de Amparo</button>
            <button class="chip-btn" data-search="Formato">📝 Formatos y Demandas</button>
            <button class="chip-btn" data-search="Jurisprudencia">🏛️ Jurisprudencia SCJN</button>
          </div>
        </div>
      </div>

      <!-- SECCIÓN: MATERIAS DESTACADAS -->
      <section class="container" style="margin-top: 3.5rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">📁 Biblioteca por Materias</h2>
            <p class="section-subtitle">Organización curricular de todas las ramas jurídicas</p>
          </div>
          <button class="btn btn-outline btn-sm" id="btn-view-all-subjects">Ver todas las materias →</button>
        </div>

        <div class="subjects-grid">
          ${subjects.slice(0, 6).map(sub => this.renderSubjectCardHTML(sub)).join('')}
        </div>
      </section>

      <!-- SECCIÓN: MATERIALES VERIFICADOS Y RECIENTES -->
      <section class="container" style="margin-top: 4rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🛡️ Materiales Verificados y Normatividad</h2>
            <p class="section-subtitle">Textos revisados oficialmente, leyes federales y del Estado de Durango</p>
          </div>
          <button class="btn btn-outline btn-sm" id="btn-view-all-docs">Ver todo el catálogo →</button>
        </div>

        <div class="documents-grid">
          ${verifiedDocs.map(doc => this.renderDocumentCardHTML(doc)).join('')}
        </div>
      </section>

      <!-- SECCIÓN CALL TO ACTION -->
      <section class="container" style="margin-top: 4.5rem;">
        <div class="about-card" style="background: linear-gradient(135deg, #1c2d5a, #0a1128); color: white; border: 2px solid var(--color-gold);">
          <div style="max-width: 750px;">
            <span class="badge badge-verified" style="margin-bottom: 0.75rem;">🏛️ Repositorio Académico Digital</span>
            <h3 style="color: white; font-size: 1.7rem; margin-bottom: 0.75rem;">
              ${auth.isAdmin() ? 'Panel de Administración y Publicación' : 'Consulta libre para estudiantes de Derecho'}
            </h3>
            <p style="color: rgba(255,255,255,0.85); margin-bottom: 1.5rem;">
              ${auth.isAdmin() 
                ? 'Como administrador puedes subir nuevos archivos PDF a Supabase Storage, moderar la cola de revisión y registrar nuevo material jurídico.' 
                : 'Accede a la legislación federal de México, leyes vigentes de Durango, criterios de la SCJN y formatos jurídicos para tu formación académica.'}
            </p>
            ${auth.isAdmin() ? `
              <button class="btn btn-gold btn-lg" id="btn-cta-upload">
                <span>📤 Subir nuevo PDF a Supabase</span>
              </button>
            ` : `
              <button class="btn btn-gold btn-lg" id="btn-cta-explore">
                <span>🔍 Explorar Todo el Catálogo</span>
              </button>
            `}
          </div>
        </div>
      </section>
    `;

    // Eventos de la vista de Inicio
    document.getElementById('btn-hero-explore')?.addEventListener('click', () => this.navigate('buscador'));
    document.getElementById('btn-hero-leyes')?.addEventListener('click', () => this.navigate('leyes'));
    document.getElementById('btn-hero-upload')?.addEventListener('click', () => StudentManager.open());
    document.getElementById('btn-cta-upload')?.addEventListener('click', () => StudentManager.open());
    document.getElementById('btn-cta-explore')?.addEventListener('click', () => this.navigate('buscador'));
    document.getElementById('btn-view-all-subjects')?.addEventListener('click', () => this.navigate('materias'));
    document.getElementById('btn-view-all-docs')?.addEventListener('click', () => this.navigate('buscador'));

    const searchInput = document.getElementById('home-quick-search');
    searchInput?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        this.searchFilters.query = searchInput.value;
        this.navigate('buscador');
      }
    });

    document.querySelectorAll('.chip-btn[data-search]').forEach(chip => {
      chip.addEventListener('click', () => {
        this.searchFilters.query = chip.getAttribute('data-search') || '';
        this.navigate('buscador');
      });
    });

    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 2: BIBLIOTECA POR MATERIAS
     ========================================================================== */
  async renderMaterias(container, selectedSubjectId = null) {
    const subjects = await db.getAllSubjects();
    const allDocs = await db.getAllDocuments();

    const normalize = (str) => (str || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

    let activeSubId = selectedSubjectId !== null && selectedSubjectId !== undefined ? selectedSubjectId : this.currentSubjectFilter;
    if (!activeSubId) activeSubId = 'all';
    this.currentSubjectFilter = activeSubId;

    const activeSubNorm = normalize(activeSubId);

    // Buscar objeto de la materia activa por ID o por Nombre
    const currentSubjectObj = subjects.find(s => 
      normalize(s.id) === activeSubNorm ||
      normalize(s.name) === activeSubNorm ||
      normalize(s.nombre) === activeSubNorm
    );

    const publicDocs = allDocs.filter(d => db.isPublicDocument(d));

    let filteredDocs = [];
    if (activeSubId !== 'all') {
      const targetIdNorm = currentSubjectObj ? normalize(currentSubjectObj.id) : activeSubNorm;
      const targetNameNorm = currentSubjectObj ? normalize(currentSubjectObj.rawName || currentSubjectObj.name || currentSubjectObj.nombre) : activeSubNorm;

      filteredDocs = publicDocs.filter(d => {
        const docSubIdNorm = normalize(d.subjectId);
        const docSubNorm = normalize(d.rawSubject || d.subject);

        return (
          docSubIdNorm === targetIdNorm ||
          docSubNorm === targetNameNorm ||
          (targetIdNorm && docSubNorm.includes(targetIdNorm)) ||
          (targetNameNorm && (docSubNorm.includes(targetNameNorm) || targetNameNorm.includes(docSubNorm)))
        );
      });
    } else {
      filteredDocs = publicDocs;
    }

    const currentSubjectDisplayName = currentSubjectObj 
      ? (currentSubjectObj.name || currentSubjectObj.nombre) 
      : (activeSubId === 'all' ? 'Todas las Materias' : activeSubId);

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">📁 Biblioteca por Materias Jurídicas</h2>
            <p class="section-subtitle">Selecciona una rama del Derecho para consultar su legislación, doctrina y apuntes.</p>
          </div>
          ${auth.isAdmin() ? `<button class="btn btn-gold btn-sm" id="btn-admin-add-subject">➕ Nueva Materia</button>` : ''}
        </div>

        <!-- Categorías Grid -->
        <div class="subjects-grid" style="margin-bottom: 2.5rem;">
          <div class="subject-card ${activeSubId === 'all' ? 'active-category' : ''}" data-subject-filter="all" style="cursor: pointer; ${activeSubId === 'all' ? 'border-color: var(--color-gold); background: var(--color-gold-light);' : ''}">
            <div class="subject-header">
              <div class="subject-icon-box">📚</div>
              <span class="subject-count-pill">${publicDocs.length}</span>
            </div>
            <h3 class="subject-title">Todas las Materias</h3>
            <p class="subject-desc">Catálogo general con todo el contenido jurídico disponible.</p>
            <div class="subject-card-footer">
              <span>${activeSubId === 'all' ? '✓ Vista general activa' : 'Ver todos los documentos →'}</span>
            </div>
          </div>
          ${subjects.map(sub => {
            const isSelected = activeSubId === sub.id || (currentSubjectObj && currentSubjectObj.id === sub.id) || (normalize(sub.name || sub.nombre) === activeSubNorm);
            return `
              <div class="subject-card ${isSelected ? 'active-category' : ''}" data-subject-filter="${sub.id}" style="cursor: pointer; ${isSelected ? 'border-color: var(--color-gold); background: var(--color-gold-light);' : ''}">
                <div class="subject-header">
                  <div class="subject-icon-box">🏛️</div>
                  <span class="subject-count-pill">${sub.count}</span>
                </div>
                <h3 class="subject-title">${sub.name || sub.nombre}</h3>
                <p class="subject-desc">${sub.desc || 'Materiales y legislación correspondiente.'}</p>
                <div class="subject-card-footer">
                  <span>${isSelected ? '✓ Materia seleccionada' : 'Explorar materia →'}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <!-- Resultados de la materia seleccionada -->
        <div id="materias-results-section" style="padding-top: 1rem;">
          <div class="section-header">
            <div class="section-title-wrap">
              <h3 class="section-title">
                ${activeSubId === 'all' ? '📚 Catálogo General de Documentos' : `📁 Documentos de: ${currentSubjectDisplayName}`}
              </h3>
              <p class="section-subtitle">Mostrando ${filteredDocs.length} documentos disponibles</p>
            </div>
            ${activeSubId !== 'all' ? `
              <button class="btn btn-secondary btn-sm" id="btn-upload-for-subject">📤 Aportar PDF a esta materia</button>
            ` : ''}
          </div>
          <div class="documents-grid">
            ${filteredDocs.length > 0 
              ? filteredDocs.map(d => this.renderDocumentCardHTML(d)).join('')
              : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No hay documentos cargados en esta materia aún. ¡Sé el primero en compartir un PDF!</p></div>'
            }
          </div>
        </div>
      </div>
    `;

    // Eventos de selección de materias
    document.querySelectorAll('[data-subject-filter]').forEach(card => {
      card.addEventListener('click', (e) => {
        e.preventDefault();
        const subId = card.getAttribute('data-subject-filter');
        this.currentSubjectFilter = subId;
        this.renderMaterias(container, subId);
        document.getElementById('materias-results-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    document.getElementById('btn-upload-for-subject')?.addEventListener('click', () => {
      StudentManager.open(currentSubjectObj ? currentSubjectObj.id : activeSubId);
    });

    document.getElementById('btn-admin-add-subject')?.addEventListener('click', async () => {
      const name = prompt('Ingresa el nombre de la nueva materia jurídica para agregar a Supabase:');
      if (name && name.trim()) {
        await AdminManager.createSubject(name.trim());
      }
    });

    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 3: BUSCADOR AVANZADO
     ========================================================================== */
  async renderBuscador(container) {
    const subjects = await db.getAllSubjects();
    const allDocs = await db.getAllDocuments();

    // Filtrar documentos iniciales según this.searchFilters (excluye pendientes de revisión por defecto)
    const filteredDocs = LegalSearchEngine.filterDocuments(allDocs, {
      ...this.searchFilters,
      allowPending: auth.isAdmin()
    });

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🔍 Buscador Jurídico Especializado</h2>
            <p class="section-subtitle">Encuentra leyes, artículos, tesis, apuntes o formatos con filtros multicriterio.</p>
          </div>
        </div>

        <!-- Barra de Búsqueda y Filtros -->
        <div class="search-widget-container" style="margin-top: 0; margin-bottom: 2rem;">
          <div class="search-input-wrap">
            <span class="search-icon-inside">🔍</span>
            <input type="text" id="search-query-input" class="main-search-input" value="${this.searchFilters.query}" placeholder="Buscar por título, autor, palabras clave, artículos (ej: Art. 14, Durango, CPEUM, Amparo)...">
          </div>

          <div class="search-filters-row">
            <!-- Materia -->
            <select id="filter-materia" class="filter-select">
              <option value="all">📁 Todas las Materias</option>
              ${subjects.map(s => `<option value="${s.id}" ${this.searchFilters.subjectId === s.id ? 'selected' : ''}>${s.name}</option>`).join('')}
            </select>

            <!-- Tipo de Documento -->
            <select id="filter-doctype" class="filter-select">
              <option value="all" ${this.searchFilters.docType === 'all' ? 'selected' : ''}>📄 Todos los Tipos</option>
              <option value="Constitución" ${this.searchFilters.docType === 'Constitución' ? 'selected' : ''}>📜 Constituciones</option>
              <option value="Código" ${this.searchFilters.docType === 'Código' ? 'selected' : ''}>⚖️ Códigos</option>
              <option value="Ley" ${this.searchFilters.docType === 'Ley' ? 'selected' : ''}>📖 Leyes</option>
              <option value="Formato" ${this.searchFilters.docType === 'Formato' ? 'selected' : ''}>📝 Formatos Jurídicos</option>
              <option value="Jurisprudencia" ${this.searchFilters.docType === 'Jurisprudencia' ? 'selected' : ''}>🏛️ Jurisprudencia SCJN</option>
              <option value="Estudiante" ${this.searchFilters.docType === 'Estudiante' ? 'selected' : ''}>🎓 PDFs de Estudiantes</option>
            </select>

            <!-- Estado de Verificación -->
            <select id="filter-status" class="filter-select">
              <option value="all" ${this.searchFilters.verificationStatus === 'all' ? 'selected' : ''}>🛡️ Todos los Estados</option>
              <option value="Material verificado" ${this.searchFilters.verificationStatus === 'Material verificado' ? 'selected' : ''}>🛡️ Material verificado</option>
              <option value="Aprobado" ${this.searchFilters.verificationStatus === 'Aprobado' ? 'selected' : ''}>🟢 Aprobado</option>
              ${auth.isAdmin() ? '<option value="Pendiente de revisión">🟡 Pendiente de revisión</option>' : ''}
            </select>

            <!-- Ámbito / Nivel -->
            <select id="filter-level" class="filter-select">
              <option value="all" ${this.searchFilters.level === 'all' ? 'selected' : ''}>🌐 Todos los Ámbitos</option>
              <option value="durango" ${this.searchFilters.level === 'durango' ? 'selected' : ''}>🏛️ Local (Estado de Durango)</option>
              <option value="federal" ${this.searchFilters.level === 'federal' ? 'selected' : ''}>🇲🇽 Federal / Nacional</option>
              <option value="internacional" ${this.searchFilters.level === 'internacional' ? 'selected' : ''}>🌐 Internacional (Tratados y Convenciones)</option>
            </select>

            <!-- Ordenar -->
            <select id="filter-sort" class="filter-select">
              <option value="recent">📅 Más recientes primero</option>
              <option value="verified-first">🛡️ Verificados primero</option>
              <option value="title-asc">🔤 Título (A-Z)</option>
            </select>

            <button id="btn-reset-filters" class="btn btn-secondary btn-sm" title="Limpiar filtros">✕ Limpiar</button>
          </div>
        </div>

        <!-- Contador de Resultados -->
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem;">
          <span style="font-size: 0.95rem; color: var(--color-text-muted);">
            Se encontraron <strong id="results-count" style="color: var(--color-primary);">${filteredDocs.length}</strong> documentos
          </span>
        </div>

        <!-- Grid de Resultados -->
        <div class="documents-grid" id="search-results-grid">
          ${filteredDocs.length > 0 
            ? filteredDocs.map(doc => this.renderDocumentCardHTML(doc)).join('')
            : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No se encontraron documentos con los criterios de búsqueda especificados.</p></div>'
          }
        </div>
      </div>
    `;

    // Eventos del buscador en tiempo real
    const queryInput = document.getElementById('search-query-input');
    const materiaSelect = document.getElementById('filter-materia');
    const doctypeSelect = document.getElementById('filter-doctype');
    const statusSelect = document.getElementById('filter-status');
    const levelSelect = document.getElementById('filter-level');
    const sortSelect = document.getElementById('filter-sort');
    const resetBtn = document.getElementById('btn-reset-filters');

    const triggerSearch = async () => {
      this.searchFilters = {
        query: queryInput.value,
        subjectId: materiaSelect.value,
        docType: doctypeSelect.value,
        verificationStatus: statusSelect.value,
        level: levelSelect.value,
        sortBy: sortSelect.value
      };

      const docs = await db.getAllDocuments();
      const results = LegalSearchEngine.filterDocuments(docs, {
        ...this.searchFilters,
        allowPending: auth.isAdmin()
      });

      const grid = document.getElementById('search-results-grid');
      const countEl = document.getElementById('results-count');

      if (countEl) countEl.textContent = results.length;
      if (grid) {
        grid.innerHTML = results.length > 0
          ? results.map(d => this.renderDocumentCardHTML(d)).join('')
          : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No se encontraron documentos con los criterios de búsqueda especificados.</p></div>';
        this.bindCardActions();
      }
    };

    queryInput?.addEventListener('input', triggerSearch);
    materiaSelect?.addEventListener('change', triggerSearch);
    doctypeSelect?.addEventListener('change', triggerSearch);
    statusSelect?.addEventListener('change', triggerSearch);
    levelSelect?.addEventListener('change', triggerSearch);
    sortSelect?.addEventListener('change', triggerSearch);

    resetBtn?.addEventListener('click', () => {
      queryInput.value = '';
      materiaSelect.value = 'all';
      doctypeSelect.value = 'all';
      statusSelect.value = 'all';
      levelSelect.value = 'all';
      sortSelect.value = 'recent';
      triggerSearch();
    });

    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 4: LEYES Y CÓDIGOS (LOCAL DURANGO, FEDERAL E INTERNACIONAL)
     ========================================================================== */
  async renderLeyes(container) {
    const allDocs = (await db.getAllDocuments()).filter(d => db.isPublicDocument(d));

    // 1. Ámbito Local (Estado de Durango)
    const durangoDocs = allDocs.filter(d => 
      (d.level || '').toLowerCase().includes('durango') || 
      (d.level || '').toLowerCase().includes('local') ||
      (d.level || '').toLowerCase().includes('estatal') ||
      d.title.toLowerCase().includes('durango') ||
      (d.source || '').toLowerCase().includes('durango')
    );

    // 2. Ámbito Internacional (Tratados y Convenciones)
    const internacionalDocs = allDocs.filter(d => 
      (d.level || '').toLowerCase().includes('internacional') ||
      (d.level || '').toLowerCase().includes('tratado') ||
      (d.level || '').toLowerCase().includes('convencion') ||
      d.title.toLowerCase().includes('tratado') ||
      d.title.toLowerCase().includes('convención') ||
      d.title.toLowerCase().includes('declaración') ||
      d.title.toLowerCase().includes('pacto') ||
      d.subjectId === 'internacional' ||
      (d.subject || '').toLowerCase().includes('internacional')
    );

    // 3. Ámbito Federal / Nacional
    const federalDocs = allDocs.filter(d => 
      !durangoDocs.includes(d) && 
      !internacionalDocs.includes(d) && (
        (d.level || '').toLowerCase().includes('nacional') || 
        (d.level || '').toLowerCase().includes('federal') || 
        d.title.includes('CPEUM') ||
        d.title.toLowerCase().includes('código nacional') ||
        d.title.toLowerCase().includes('general de') ||
        d.docType.toLowerCase().includes('ley') ||
        d.docType.toLowerCase().includes('código') ||
        d.docType.toLowerCase().includes('constitución')
      )
    );

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">⚖️ Leyes, Códigos y Normatividad</h2>
            <p class="section-subtitle">Consulta estructurada del marco normativo local de Durango, legislación federal de México e instrumentos internacionales.</p>
          </div>
        </div>

        <!-- 1. BLOQUE LOCAL (ESTADO DE DURANGO) -->
        <div style="margin-bottom: 3.5rem; background: var(--color-bg-card); padding: 1.75rem; border-radius: var(--radius-lg); border: 1px solid var(--color-border); border-left: 5px solid #059669;">
          <div class="section-header" style="border-bottom: 1px solid var(--color-border); padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;">
            <div class="section-title-wrap">
              <span class="badge" style="background: rgba(5, 150, 105, 0.15); color: #059669; font-weight: 700; margin-bottom: 0.4rem; display: inline-block;">🏛️ Ámbito Local (Estado de Durango)</span>
              <h3 class="section-title" style="font-size: 1.4rem; margin: 0;">Legislación Estatal y Códigos de Durango</h3>
              <p class="section-subtitle" style="margin: 0.3rem 0 0 0;">Constitución de Durango, Códigos Estatales (Penal, Civil) y leyes vigentes del Estado de Durango.</p>
            </div>
            <a href="https://congresodurango.gob.mx/leyes/" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm" style="border-color: #059669; color: #059669;">
              <span>🏛️ Consultar fuente oficial: Congreso del Estado de Durango ↗</span>
            </a>
          </div>
          <div class="documents-grid">
            ${durangoDocs.length > 0
              ? durangoDocs.map(d => this.renderDocumentCardHTML(d)).join('')
              : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No hay leyes locales registradas actualmente. Los administradores pueden incorporar PDFs desde el panel.</p></div>'
            }
          </div>
        </div>

        <!-- 2. BLOQUE FEDERAL / NACIONAL -->
        <div style="margin-bottom: 3.5rem; background: var(--color-bg-card); padding: 1.75rem; border-radius: var(--radius-lg); border: 1px solid var(--color-border); border-left: 5px solid #1d4ed8;">
          <div class="section-header" style="border-bottom: 1px solid var(--color-border); padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;">
            <div class="section-title-wrap">
              <span class="badge" style="background: rgba(29, 78, 216, 0.15); color: #1d4ed8; font-weight: 700; margin-bottom: 0.4rem; display: inline-block;">🇲🇽 Ámbito Federal / Nacional</span>
              <h3 class="section-title" style="font-size: 1.4rem; margin: 0;">Legislación Federal, CPEUM y Códigos Nacionales</h3>
              <p class="section-subtitle" style="margin: 0.3rem 0 0 0;">Constitución Federal (CPEUM), códigos nacionales y leyes reglamentarias vigentes de los Estados Unidos Mexicanos.</p>
            </div>
            <a href="https://www.diputados.gob.mx/LeyesBiblio/" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm" style="border-color: #1d4ed8; color: #1d4ed8;">
              <span>🇲🇽 Consultar fuente oficial: Cámara de Diputados ↗</span>
            </a>
          </div>
          <div class="documents-grid">
            ${federalDocs.length > 0
              ? federalDocs.map(d => this.renderDocumentCardHTML(d)).join('')
              : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No hay leyes federales registradas actualmente.</p></div>'
            }
          </div>
        </div>

        <!-- 3. BLOQUE INTERNACIONAL -->
        <div style="margin-bottom: 3rem; background: var(--color-bg-card); padding: 1.75rem; border-radius: var(--radius-lg); border: 1px solid var(--color-border); border-left: 5px solid #d97706;">
          <div class="section-header" style="border-bottom: 1px solid var(--color-border); padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;">
            <div class="section-title-wrap">
              <span class="badge" style="background: rgba(217, 119, 6, 0.15); color: #d97706; font-weight: 700; margin-bottom: 0.4rem; display: inline-block;">🌐 Ámbito Internacional</span>
              <h3 class="section-title" style="font-size: 1.4rem; margin: 0;">Tratados, Convenciones y Derechos Humanos</h3>
              <p class="section-subtitle" style="margin: 0.3rem 0 0 0;">Tratados internacionales suscritos y ratificados por el Estado Mexicano en términos del Artículo 133 Constitucional.</p>
            </div>
            <a href="https://bj.scjn.gob.mx/tratados" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm" style="border-color: #d97706; color: #d97706;">
              <span>🌐 Consultar Tratados Internacionales (SCJN) ↗</span>
            </a>
          </div>
          <div class="documents-grid">
            ${internacionalDocs.length > 0
              ? internacionalDocs.map(d => this.renderDocumentCardHTML(d)).join('')
              : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No hay tratados internacionales cargados actualmente. Puedes consultar el catálogo oficial de la SCJN a través del enlace superior.</p></div>'
            }
          </div>
        </div>
      </div>
    `;

    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 5: JURISPRUDENCIA
     ========================================================================== */
  async renderJurisprudencia(container) {
    const allDocs = (await db.getAllDocuments()).filter(d => db.isPublicDocument(d));
    const jurDocs = allDocs.filter(d => d.docType.toLowerCase().includes('jurisprudencia') || d.title.toLowerCase().includes('jurisprudencia'));

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🏛️ Jurisprudencia y Criterios SCJN</h2>
            <p class="section-subtitle">Criterios obligatorios y tesis relevantes del Pleno y Salas de la Suprema Corte de Justicia de la Nación.</p>
          </div>
          <a href="https://sjf2.scjn.gob.mx/" target="_blank" rel="noopener" class="btn btn-gold btn-sm">🔗 Semanario Judicial (SJF) ↗</a>
        </div>

        <div class="documents-grid">
          ${jurDocs.map(d => this.renderDocumentCardHTML(d)).join('')}
        </div>
      </div>
    `;

    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 6: APUNTES Y MATERIALES
     ========================================================================== */
  async renderApuntes(container) {
    const allDocs = (await db.getAllDocuments()).filter(d => db.isPublicDocument(d));
    const matDocs = allDocs.filter(d => 
      d.docType.toLowerCase().includes('guía') || 
      d.docType.toLowerCase().includes('apunte') || 
      d.docType.toLowerCase().includes('cuadro')
    );

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">📚 Apuntes y Guías de Estudio</h2>
            <p class="section-subtitle">Materiales didácticos, cuadros sinópticos y resúmenes de cátedra para reforzar tu aprendizaje.</p>
          </div>
          ${auth.isAdmin() ? `
            <button class="btn btn-gold btn-sm" id="btn-share-notes">📤 Subir Guía o Apunte (Admin)</button>
          ` : ''}
        </div>

        <div class="documents-grid">
          ${matDocs.map(d => this.renderDocumentCardHTML(d)).join('')}
        </div>
      </div>
    `;

    document.getElementById('btn-share-notes')?.addEventListener('click', () => StudentManager.open());
    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 7: FORMATOS Y MODELOS JURÍDICOS PRÁCTICOS
     ========================================================================== */
  async renderFormatos(container) {
    const allDocs = (await db.getAllDocuments()).filter(d => db.isPublicDocument(d));
    const fmtDocs = allDocs.filter(d => d.docType.toLowerCase().includes('formato') || d.docType.toLowerCase().includes('machote'));

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">📝 Formatos y Modelos Jurídicos Prácticos</h2>
            <p class="section-subtitle">Modelos de demandas, contratos, recursos y amparos listos para estudio y práctica forense.</p>
          </div>
        </div>

        <div class="alert alert-info">
          <span class="alert-icon">💡</span>
          <div class="alert-content">
            <strong>Instrucciones de Uso:</strong>
            <p>Haz clic en <strong>Visualizar</strong> en cualquier formato para ver la estructura, copiar el texto al portapapeles o descargarlo en formato editable.</p>
          </div>
        </div>

        <div class="documents-grid">
          ${fmtDocs.map(d => this.renderDocumentCardHTML(d)).join('')}
        </div>
      </div>
    `;

    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 8: REPOSITORIO DE DOCUMENTOS Y PDFS ACADÉMICOS
     ========================================================================== */
  async renderEstudiantes(container) {
    const allDocs = (await db.getAllDocuments()).filter(d => db.isPublicDocument(d));
    const isAdmin = auth.isAdmin();

    // Documentos colaborativos / Supabase / Aportes (solo aprobados o verificados en vista pública)
    const studentDocs = allDocs.filter(d => 
      d.docType.includes('Estudiante') || d.docType.includes('Compartido') || d.studentSubmitter || d.isSupabase
    );

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🎓 Documentos y PDFs Académicos</h2>
            <p class="section-subtitle">Repositorio de consulta y descarga libre de tesis, compendios y materiales jurídicos en formato digital.</p>
          </div>
          <div class="estudiantes-header-actions">
            <button type="button" class="btn btn-gold" id="btn-student-contribute">
              <span>+ Aportar PDF / Información</span>
            </button>
            ${isAdmin ? `
              <button type="button" class="btn btn-outline btn-sm" id="btn-student-view-upload">
                <span>📤 Subir Nuevo PDF (Admin)</span>
              </button>
            ` : ''}
          </div>
        </div>

        <!-- Información de Acceso Libre -->
        <div class="alert alert-info">
          <span class="alert-icon">📖</span>
          <div class="alert-content">
            <strong>Acceso Libre y Aportes Moderados para Estudiantes:</strong>
            <p>Todos los documentos publicados están disponibles para lectura y descarga gratuita. Si deseas compartir un PDF o información académica, utiliza <strong>"+ Aportar PDF / Información"</strong>; tu aporte quedará en revisión administrativa antes de publicarse.</p>
          </div>
        </div>

        <!-- Documentos -->
        <div class="documents-grid">
          ${studentDocs.length > 0 
            ? studentDocs.map(d => this.renderDocumentCardHTML(d)).join('')
            : '<div class="alert alert-info" style="grid-column: 1/-1;"><p>No hay PDFs adicionales actualmente en esta sección. Todo el cuerpo normativo, leyes, códigos y formatos están disponibles en sus respectivas secciones.</p></div>'
          }
        </div>
      </div>
    `;

    document.getElementById('btn-student-contribute')?.addEventListener('click', () => StudentContributionManager.open());
    document.getElementById('btn-student-view-upload')?.addEventListener('click', () => StudentManager.open());
    this.bindCardActions();
  }

  /* ==========================================================================
     VISTA 9: FUENTES OFICIALES
     ========================================================================== */
  async renderFuentes(container) {
    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">🏛️ Fuentes Oficiales y Portales Jurídicos</h2>
            <p class="section-subtitle">Directorios directos a los órganos legislativos, ejecutivos y judiciales de México y el Estado de Durango.</p>
          </div>
        </div>

        <div class="sources-grid">
          ${OFFICIAL_SOURCES.map(source => `
            <div class="source-card">
              <div>
                <div class="source-header">
                  <h3 class="source-title">${source.name}</h3>
                  <span class="badge ${source.badge === 'Durango' ? 'badge-approved' : 'badge-admin'}">${source.badge}</span>
                </div>
                <div style="font-size: 0.8rem; color: var(--color-primary); font-weight: 600; margin-bottom: 0.6rem;">
                  📍 ${source.jurisdiction} • ${source.category}
                </div>
                <p class="source-desc">${source.description}</p>
              </div>
              <a href="${source.url}" target="_blank" rel="noopener" class="btn btn-outline btn-sm" style="width: 100%; justify-content: center;">
                <span>🔗 Visitar Portal Oficial ↗</span>
              </a>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  /* ==========================================================================
     VISTA 10: ACERCA DEL PROYECTO & MANUAL DE ADMINISTRACIÓN
     ========================================================================== */
  async renderAcerca(container) {
    container.innerHTML = `
      <div class="container" style="padding-top: 2rem; max-width: 950px;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">📖 Acerca de la Biblioteca Jurídica Universitaria ICEP</h2>
            <p class="section-subtitle">Misión institucional, guía de uso y políticas de la plataforma.</p>
          </div>
        </div>

        <!-- Tarjeta de Misión -->
        <div class="about-card">
          <h3>🏛️ Misión del Proyecto</h3>
          <p>
            La <strong>Biblioteca Jurídica Universitaria ICEP</strong> nace como un espacio digital accesible e intuitivo diseñado para facilitar la consulta, el estudio y la investigación del Derecho. Nuestra misión es centralizar la doctrina, legislación, apuntes y formatos legales esenciales, poniendo al alcance de estudiantes y docentes de la <strong>Universidad ICEP</strong> las herramientas necesarias para fortalecer su formación académica y ejercicio legal.
          </p>
        </div>

        <!-- Guía de Uso: Para Estudiantes -->
        <div class="about-card" style="border-left: 4px solid var(--color-gold);">
          <h3>📌 Para Estudiantes</h3>
          <p style="color: var(--color-text-muted); margin-bottom: 1.25rem;">
            Accede a todo el material académico de forma libre, sin necesidad de registro ni inicio de sesión.
          </p>

          <div style="display: flex; flex-direction: column; gap: 1.1rem;">
            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <div style="min-width: 2rem; height: 2rem; background: var(--color-gold); color: #0a1128; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.9rem;">1</div>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Consulta Libre</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Explora el catálogo de leyes, jurisprudencia, formatos y apuntes sin necesidad de registro ni inicio de sesión.</p>
              </div>
            </div>

            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <div style="min-width: 2rem; height: 2rem; background: var(--color-gold); color: #0a1128; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.9rem;">2</div>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Búsqueda y Filtros</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Utiliza la barra de búsqueda superior o filtra por materia/categoría para localizar rápidamente el material académico que necesitas.</p>
              </div>
            </div>

            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <div style="min-width: 2rem; height: 2rem; background: var(--color-gold); color: #0a1128; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.9rem;">3</div>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Visualización y Descarga</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Haz clic en cualquier documento para abrir el visor en línea o descárgalo directamente a tu dispositivo en formato PDF.</p>
              </div>
            </div>
          </div>
        </div>

        <!-- Guía de Uso: Para Administradores -->
        <div class="about-card" style="border-left: 4px solid #6c63ff;">
          <h3>🔐 Para Administradores</h3>
          <p style="color: var(--color-text-muted); margin-bottom: 1.25rem;">
            Gestiona la biblioteca de forma segura y centralizada con acceso restringido por credenciales.
          </p>

          <div style="display: flex; flex-direction: column; gap: 1.1rem;">
            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <div style="min-width: 2rem; height: 2rem; background: #6c63ff; color: #fff; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.9rem;">1</div>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Acceso Seguro</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Haz clic en el botón <strong>"Iniciar Sesión"</strong> en la barra superior e ingresa con tus credenciales de administrador.</p>
              </div>
            </div>

            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <div style="min-width: 2rem; height: 2rem; background: #6c63ff; color: #fff; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.9rem;">2</div>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Subida de Documentos</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Abre el formulario de subida, asigna el título, autor, materia y categoría, y adjunta el archivo PDF. El archivo se guardará automáticamente en la nube.</p>
              </div>
            </div>

            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <div style="min-width: 2rem; height: 2rem; background: #6c63ff; color: #fff; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.9rem;">3</div>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Control y Mantenimiento</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Gestiona y mantén actualizada la biblioteca con un solo clic.</p>
              </div>
            </div>
          </div>
        </div>

        <!-- Reglas y Políticas de la Plataforma -->
        <div class="about-card" style="border-left: 4px solid #2ecc71;">
          <h3>📋 Reglas y Políticas de la Plataforma</h3>
          <p style="color: var(--color-text-muted); margin-bottom: 1.25rem;">
            Para garantizar la calidad, integridad y propósito académico de la biblioteca, toda interacción con la plataforma se rige por las siguientes políticas:
          </p>

          <div style="display: flex; flex-direction: column; gap: 1rem;">
            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <span style="font-size: 1.5rem;">📚</span>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Uso Exclusivo Académico</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Todo el material alojado tiene como único fin la consulta académica y el desarrollo estudiantil.</p>
              </div>
            </div>

            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <span style="font-size: 1.5rem;">📄</span>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Calidad de Archivos</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Todos los documentos subidos por la administración deben estar en formato PDF legible y completo.</p>
              </div>
            </div>

            <div style="background: var(--color-bg-alt); padding: 1.25rem; border-radius: var(--radius-md); display: flex; gap: 1rem; align-items: flex-start;">
              <span style="font-size: 1.5rem;">✍️</span>
              <div>
                <h4 style="color: var(--color-primary-dark); margin-bottom: 0.3rem;">Propiedad e Identidad</h4>
                <p style="font-size: 0.9rem; color: var(--color-text-main);">Se respeta el crédito a los autores de las obras, jurisprudencias y materiales doctrinales compartidos.</p>
              </div>
            </div>
          </div>
        </div>

        <!-- Aviso de Responsabilidad Jurídica -->
        <div class="alert alert-info">
          <span class="alert-icon">⚖️</span>
          <div class="alert-content">
            <strong>Aviso de Responsabilidad Jurídica:</strong>
            <p>
              La plataforma funciona exclusivamente como una biblioteca académica y repositorio de consulta. No constituye asesoría jurídica formal ni sustituye el criterio de abogados titulados o las publicaciones oficiales de los diarios de gobierno.
            </p>
          </div>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
     VISTA: INICIO DE SESIÓN DE ADMINISTRADOR (/admin / #admin sin sesión)
     ========================================================================== */
  renderAdminLoginView(container) {
    container.innerHTML = `
      <div class="container admin-login-page">
        <div class="admin-login-card">
          <div class="admin-login-card-header">
            <span class="badge badge-admin">🔐 Acceso Administrativo</span>
            <h2>Panel de Administración ICEP</h2>
            <p>Inicia sesión con tu cuenta de administrador de Supabase para gestionar ubicaciones de tribunales y recursos de la biblioteca.</p>
          </div>

          <form id="inline-admin-login-form" class="admin-login-card-body">
            <div class="login-error-msg" id="inline-admin-login-error"></div>

            <div class="form-group" style="margin-bottom: 1.15rem;">
              <label for="inline-admin-email" class="form-label">Correo electrónico <span class="req">*</span></label>
              <input type="email" id="inline-admin-email" class="form-input" placeholder="admin@icep.edu.mx" required autocomplete="username">
            </div>

            <div class="form-group" style="margin-bottom: 1.35rem;">
              <label for="inline-admin-password" class="form-label">Contraseña <span class="req">*</span></label>
              <input type="password" id="inline-admin-password" class="form-input" placeholder="••••••••" required autocomplete="current-password">
            </div>

            <button type="submit" id="inline-admin-submit" class="btn btn-gold btn-lg" style="width: 100%;">
              <span>🔓 Iniciar Sesión</span>
            </button>
          </form>

          <div class="admin-login-card-footer">
            <a href="#tribunales" class="admin-back-link" data-inline-nav="tribunales">← Volver a Ubicaciones de Tribunales</a>
            <a href="#inicio" class="admin-back-link" data-inline-nav="inicio">Ir al Inicio</a>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-inline-nav]').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        this.navigate(link.getAttribute('data-inline-nav'));
      });
    });

    const form = document.getElementById('inline-admin-login-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('inline-admin-email')?.value.trim();
      const password = document.getElementById('inline-admin-password')?.value;
      const errorEl = document.getElementById('inline-admin-login-error');
      const submitBtn = document.getElementById('inline-admin-submit');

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
          submitBtn.innerHTML = '<span>⏳ Autenticando...</span>';
        }
        if (errorEl) {
          errorEl.textContent = '';
          errorEl.classList.remove('visible');
        }

        await auth.login(email, password);
        window.showToast('¡Sesión de administrador iniciada con éxito!', 'success');
        await this.renderCurrentView();
      } catch (err) {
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

  /* ==========================================================================
     VISTA: PANEL DE ADMINISTRACIÓN
     ========================================================================== */
  async renderAdminDashboard(container) {
    const stats = await db.getStats();
    const allDocs = await db.getAllDocuments();
    const subjects = await db.getAllSubjects();
    let tribunales = [];
    try {
      tribunales = await db.getAllTribunales();
    } catch (err) {
      console.warn('[AdminDashboard] No se pudieron cargar tribunales:', err);
    }

    if (!this.currentAdminTab) {
      this.currentAdminTab = 'review-queue';
    }

    let initialTabHTML = '';
    if (this.currentAdminTab === 'review-queue') {
      initialTabHTML = '<div id="admin-tab-review-host"></div>';
    } else if (this.currentAdminTab === 'all-docs') {
      initialTabHTML = this.renderAdminAllDocsTableHTML(allDocs);
    } else if (this.currentAdminTab === 'subjects-mgr') {
      initialTabHTML = this.renderAdminSubjectsManagerHTML(subjects);
    } else if (this.currentAdminTab === 'tribunales-mgr') {
      initialTabHTML = '<div id="admin-tab-tribunales-host"></div>';
    } else if (this.currentAdminTab === 'backup-mgr') {
      initialTabHTML = this.renderAdminBackupHTML();
    }

    container.innerHTML = `
      <div class="container" style="padding-top: 2rem;">
        <div class="section-header">
          <div class="section-title-wrap">
            <h2 class="section-title">⚖️ Panel de Administración y Moderación</h2>
            <p class="section-subtitle">Gestión centralizada de documentos, verificación académica, categorías y base de datos.</p>
          </div>
          <div style="display: flex; gap: 0.6rem; flex-wrap: wrap;">
            <button class="btn btn-gold btn-sm" id="btn-admin-go-tribunales">🏛️ Gestionar Tribunales</button>
            <button class="btn btn-danger btn-sm" id="btn-admin-dashboard-logout">🚪 Cerrar sesión</button>
          </div>
        </div>

        <!-- Tarjetas de Métricas -->
        <div class="admin-metrics-grid">
          <div class="metric-card">
            <div class="metric-icon-box metric-blue">📄</div>
            <div class="metric-data">
              <h4>${stats.totalDocs}</h4>
              <span>Total Documentos</span>
            </div>
          </div>
          <div class="metric-card">
            <div class="metric-icon-box metric-gold">🛡️</div>
            <div class="metric-data">
              <h4>${stats.verifiedDocs}</h4>
              <span>Verificados</span>
            </div>
          </div>
          <div class="metric-card">
            <div class="metric-icon-box metric-amber">🟡</div>
            <div class="metric-data">
              <h4>${stats.pendingDocs}</h4>
              <span>Pendientes</span>
            </div>
          </div>
          <div class="metric-card">
            <div class="metric-icon-box metric-green">📁</div>
            <div class="metric-data">
              <h4>${stats.totalSubjects}</h4>
              <span>Materias</span>
            </div>
          </div>
        </div>

        <!-- Tabs de Administración -->
        <div class="admin-tabs-nav">
          <button class="admin-tab-btn ${this.currentAdminTab === 'review-queue' ? 'active' : ''}" data-admin-tab="review-queue">📋 Cola de Revisión (${stats.pendingDocs})</button>
          <button class="admin-tab-btn ${this.currentAdminTab === 'all-docs' ? 'active' : ''}" data-admin-tab="all-docs">📚 Todos los Documentos (${stats.totalDocs})</button>
          <button class="admin-tab-btn ${this.currentAdminTab === 'subjects-mgr' ? 'active' : ''}" data-admin-tab="subjects-mgr">📁 Gestión de Materias (${stats.totalSubjects})</button>
          <button class="admin-tab-btn ${this.currentAdminTab === 'tribunales-mgr' ? 'active' : ''}" data-admin-tab="tribunales-mgr" id="admin-tab-btn-tribunales">🏛️ Gestión de Tribunales (${tribunales.length})</button>
          <button class="admin-tab-btn ${this.currentAdminTab === 'backup-mgr' ? 'active' : ''}" data-admin-tab="backup-mgr">💾 Respaldo y Base de Datos</button>
        </div>

        <!-- Contenido de Tabs -->
        <div id="admin-tab-content">
          ${initialTabHTML}
        </div>
      </div>
    `;

    const mountReviewAdminTab = async (hostEl, preloadedDocs = null, preloadedSubjects = null) => {
      if (!hostEl) return;
      await StudentContributionManager.renderAdminReviewPanel(hostEl, {
        docs: preloadedDocs,
        subjects: preloadedSubjects
      });
    };

    const mountTribunalesAdminTab = async (hostEl) => {
      if (!hostEl) return;
      await TribunalesManager.renderAdminManager(hostEl, {
        onMutated: (rows) => {
          const tabBtn = document.getElementById('admin-tab-btn-tribunales');
          if (tabBtn && Array.isArray(rows)) {
            tabBtn.textContent = `🏛️ Gestión de Tribunales (${rows.length})`;
          }
        }
      });
    };

    if (this.currentAdminTab === 'review-queue') {
      await mountReviewAdminTab(document.getElementById('admin-tab-review-host'), allDocs, subjects);
    } else if (this.currentAdminTab === 'tribunales-mgr') {
      await mountTribunalesAdminTab(document.getElementById('admin-tab-tribunales-host'));
    }

    // Eventos de tabs
    document.querySelectorAll('.admin-tab-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        document.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const tab = btn.getAttribute('data-admin-tab');
        this.currentAdminTab = tab;
        const tabContent = document.getElementById('admin-tab-content');

        if (tab === 'review-queue') {
          tabContent.innerHTML = '<div id="admin-tab-review-host"></div>';
          await mountReviewAdminTab(document.getElementById('admin-tab-review-host'));
          return;
        } else if (tab === 'all-docs') {
          tabContent.innerHTML = this.renderAdminAllDocsTableHTML(allDocs);
        } else if (tab === 'subjects-mgr') {
          tabContent.innerHTML = this.renderAdminSubjectsManagerHTML(subjects);
        } else if (tab === 'tribunales-mgr') {
          tabContent.innerHTML = '<div id="admin-tab-tribunales-host"></div>';
          await mountTribunalesAdminTab(document.getElementById('admin-tab-tribunales-host'));
          return;
        } else if (tab === 'backup-mgr') {
          tabContent.innerHTML = this.renderAdminBackupHTML();
        }

        this.bindAdminTableEvents();
      });
    });

    document.getElementById('btn-admin-go-tribunales')?.addEventListener('click', () => {
      this.navigate('tribunales');
    });

    document.getElementById('btn-admin-dashboard-logout')?.addEventListener('click', async () => {
      await auth.logout();
      window.showToast('Sesión de administrador cerrada correctamente.', 'info');
      this.renderCurrentView();
    });

    this.bindAdminTableEvents();
  }

  renderAdminReviewQueueHTML(allDocs) {
    const pendingDocs = allDocs.filter(d => db.isPendingDocument(d));

    if (pendingDocs.length === 0) {
      return `
        <div class="about-card" style="text-align: center; padding: 3rem;">
          <span style="font-size: 3rem;">🎉</span>
          <h3 style="margin-top: 0.75rem;">¡No hay documentos pendientes de revisión!</h3>
          <p style="color: var(--color-text-muted);">Todos los aportes estudiantiles han sido revisados y procesados.</p>
        </div>
      `;
    }

    return `
      <div class="table-responsive">
        <table class="admin-table">
          <thead>
            <tr>
              <th>Título del Documento</th>
              <th>Materia</th>
              <th>Autor / Remitente</th>
              <th>Fecha</th>
              <th>Estado</th>
              <th style="text-align: right;">Acciones de Moderación</th>
            </tr>
          </thead>
          <tbody>
            ${pendingDocs.map(doc => `
              <tr>
                <td>
                  <strong>${doc.title}</strong>
                  <br><small class="text-muted">${doc.docType}</small>
                </td>
                <td><span class="doc-subject-tag">${doc.subject}</span></td>
                <td>${doc.studentSubmitter || doc.author}</td>
                <td>${doc.publishDate}</td>
                <td><span class="badge badge-pending">🟡 Pendiente</span></td>
                <td style="text-align: right;">
                  <div class="admin-actions-cell" style="justify-content: flex-end;">
                    <button class="btn btn-secondary btn-sm" data-action="view" data-id="${doc.id}" title="Revisar contenido">👁️ Ver</button>
                    <button class="btn btn-gold btn-sm" data-action="verify" data-id="${doc.id}" title="Marcar como Material Verificado">🛡️ Verificar</button>
                    <button class="btn btn-primary btn-sm" data-action="approve" data-id="${doc.id}" title="Aprobar sin verificar">🟢 Aprobar</button>
                    <button class="btn btn-secondary btn-sm" data-action="edit" data-id="${doc.id}" title="Editar metadatos">✏️</button>
                    <button class="btn btn-danger btn-sm" data-action="reject" data-id="${doc.id}" title="Rechazar">🔴</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  renderAdminAllDocsTableHTML(allDocs) {
    return `
      <div class="table-responsive">
        <table class="admin-table">
          <thead>
            <tr>
              <th>Título</th>
              <th>Materia</th>
              <th>Tipo</th>
              <th>Estado</th>
              <th style="text-align: right;">Acciones</th>
            </tr>
          </thead>
          <tbody>
            ${allDocs.map(doc => `
              <tr>
                <td>
                  <strong>${doc.title}</strong>
                  <br><small class="text-muted">${doc.author} • ${doc.source}</small>
                </td>
                <td><span class="doc-subject-tag">${doc.subject}</span></td>
                <td><small>${doc.docType}</small></td>
                <td>
                  <span class="badge ${
                    db.isVerifiedDocument(doc) ? 'badge-verified' :
                    db.isPendingDocument(doc) ? 'badge-pending' :
                    db.isRejectedDocument(doc) ? 'badge-rejected' : 'badge-approved'
                  }">
                    ${doc.verificationStatus}
                  </span>
                </td>
                <td style="text-align: right;">
                  <div class="admin-actions-cell" style="justify-content: flex-end;">
                    <button class="btn btn-secondary btn-sm" data-action="view" data-id="${doc.id}">👁️</button>
                    <button class="btn btn-secondary btn-sm" data-action="edit" data-id="${doc.id}">✏️</button>
                    ${!db.isVerifiedDocument(doc) ? `<button class="btn btn-gold btn-sm" data-action="verify" data-id="${doc.id}">🛡️</button>` : ''}
                    <button class="btn btn-danger btn-sm" data-action="delete" data-id="${doc.id}">🗑️</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  renderAdminSubjectsManagerHTML(subjects) {
    return `
      <div style="display: grid; grid-template-columns: 1fr 2fr; gap: 2rem;">
        <!-- Formulario Crear Materia -->
        <div class="about-card">
          <h3>➕ Agregar Nueva Materia</h3>
          <p style="font-size: 0.85rem; color: var(--color-text-muted); margin-bottom: 1.25rem;">
            Crea una nueva materia en la base de datos de Supabase. Estará disponible de inmediato en toda la plataforma.
          </p>
          <form id="form-create-subject">
            <div class="form-group" style="margin-bottom: 1.25rem;">
              <label for="new-sub-name" class="form-label">Nombre de la Materia <span class="req">*</span></label>
              <input type="text" id="new-sub-name" class="form-input" placeholder="Ej: Derecho Ambiental, Derecho Notarial..." required autocomplete="off">
            </div>
            <button type="submit" id="btn-submit-create-subject" class="btn btn-gold" style="width: 100%;">
              <span>➕ Guardar Materia en Supabase</span>
            </button>
          </form>
        </div>

        <!-- Lista de Materias Existentes -->
        <div class="about-card">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem;">
            <h3>📁 Materias Activas en Supabase (${subjects.length})</h3>
            <span class="badge badge-verified">Supabase en Tiempo Real</span>
          </div>
          <div id="admin-subjects-list" style="display: flex; flex-direction: column; gap: 0.75rem; max-height: 520px; overflow-y: auto; padding-right: 0.25rem;">
            ${subjects.length > 0 ? subjects.map(s => `
              <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.85rem 1.1rem; background: var(--color-bg-alt); border-radius: var(--radius-md); border: 1px solid var(--color-border);">
                <div style="display: flex; align-items: center; gap: 0.75rem;">
                  <span style="font-size: 1.4rem;">🏛️</span>
                  <div>
                    <strong style="color: var(--color-primary-dark); font-size: 0.95rem;">${s.name || s.nombre}</strong>
                    <br><small class="text-muted">${s.count} documento(s) asociado(s) • ID: <code>${s.id}</code></small>
                  </div>
                </div>
                <button class="btn btn-danger btn-sm" data-action="delete-subject" data-id="${s.id}" data-name="${s.name || s.nombre}" title="Eliminar materia de Supabase" style="display: inline-flex; align-items: center; gap: 0.35rem;">
                  <span>🗑️ Eliminar</span>
                </button>
              </div>
            `).join('') : '<p class="text-muted">No hay materias registradas en Supabase.</p>'}
          </div>
        </div>
      </div>
    `;
  }

  renderAdminBackupHTML() {
    return `
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 2rem;">
        <div class="about-card">
          <h3>💾 Exportar Respaldo Completo</h3>
          <p>Descarga un archivo JSON seguro con todos los documentos, materias, configuraciones y PDFs almacenados en el navegador.</p>
          <button class="btn btn-gold btn-lg" id="btn-export-backup" style="margin-top: 1rem;">
            <span>⬇️ Descargar Respaldo JSON</span>
          </button>
        </div>

        <div class="about-card">
          <h3>📂 Restaurar desde Respaldo JSON</h3>
          <p>Restaura la biblioteca a partir de un archivo de respaldo previamente descargado.</p>
          <input type="file" id="input-import-backup" accept=".json,application/json" style="margin-top: 1rem; margin-bottom: 1rem; display: block;">
          <button class="btn btn-outline" id="btn-trigger-import">
            <span>⬆️ Restaurar Base de Datos</span>
          </button>
        </div>

        <div class="about-card" style="grid-column: 1/-1; border-color: #fca5a5; background: #fff5f5;">
          <h3 style="color: #991b1b;">⚠️ Restablecer Valores de Fábrica</h3>
          <p style="color: #7f1d1d;">Restaura la base de datos a los valores oficiales predeterminados (CPEUM, Constitución de Durango, Códigos y Formatos base).</p>
          <button class="btn btn-danger" id="btn-reset-seed" style="margin-top: 1rem;">Restablecer a Datos Iniciales</button>
        </div>
      </div>
    `;
  }

  bindAdminTableEvents() {
    // Ver documento
    document.querySelectorAll('[data-action="view"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const doc = await db.getDocumentById(id);
        if (doc) DocumentViewer.open(doc);
      });
    });

    // Verificar documento
    document.querySelectorAll('[data-action="verify"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        AdminManager.verifyDocument(id);
      });
    });

    // Aprobar documento
    document.querySelectorAll('[data-action="approve"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        AdminManager.approveDocument(id);
      });
    });

    // Rechazar documento
    document.querySelectorAll('[data-action="reject"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        AdminManager.rejectDocument(id);
      });
    });

    // Editar documento
    document.querySelectorAll('[data-action="edit"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        AdminManager.openEditModal(id);
      });
    });

    // Eliminar documento
    document.querySelectorAll('[data-action="delete"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        AdminManager.deleteDocument(id);
      });
    });

    // Crear Materia (Asíncrono con control de errores y limpieza de campo)
    const createSubForm = document.getElementById('form-create-subject');
    createSubForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nameInput = document.getElementById('new-sub-name');
      const submitBtn = document.getElementById('btn-submit-create-subject');
      const name = nameInput?.value?.trim();

      if (!name) {
        window.showToast?.('Por favor ingresa un nombre para la materia.', 'warning');
        return;
      }

      try {
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.innerHTML = '<span>⏳ Guardando en Supabase...</span>';
        }

        const success = await AdminManager.createSubject(name);
        if (success && nameInput) {
          nameInput.value = '';
        }
      } catch (err) {
        console.error('[Admin] Error al agregar materia:', err);
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = '<span>➕ Guardar Materia en Supabase</span>';
        }
      }
    });

    // Eliminar Materia con Confirmación y Supabase
    document.querySelectorAll('[data-action="delete-subject"]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        const id = btn.getAttribute('data-id');
        const name = btn.getAttribute('data-name') || 'esta materia';
        await AdminManager.deleteSubject(id, name);
      });
    });

    // Exportar Respaldo
    document.getElementById('btn-export-backup')?.addEventListener('click', () => {
      AdminManager.exportBackup();
    });

    // Importar Respaldo
    const importInput = document.getElementById('input-import-backup');
    document.getElementById('btn-trigger-import')?.addEventListener('click', () => {
      if (importInput && importInput.files && importInput.files[0]) {
        AdminManager.importBackup(importInput.files[0]);
      } else {
        window.showToast?.('Por favor selecciona un archivo JSON de respaldo', 'warning');
      }
    });

    // Reset Seed
    document.getElementById('btn-reset-seed')?.addEventListener('click', () => {
      AdminManager.resetDatabase();
    });
  }

  /* ==========================================================================
     HELPERS: GENERACIÓN DE TARJETAS HTML
     ========================================================================== */
  renderSubjectCardHTML(sub) {
    return `
      <div class="subject-card" data-subject-id="${sub.id}">
        <div>
          <div class="subject-header">
            <div class="subject-icon-box">🏛️</div>
            <span class="subject-count-pill">${sub.count} docs</span>
          </div>
          <h3 class="subject-title">${sub.name}</h3>
          <p class="subject-desc">${sub.desc || 'Legislación, doctrina y formatos aplicables.'}</p>
        </div>
        <div class="subject-card-footer">
          <span>Ver materiales →</span>
        </div>
      </div>
    `;
  }

  escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  renderDocumentCardHTML(doc) {
    const isVerified = db.isVerifiedDocument(doc);
    const isPending = db.isPendingDocument(doc);
    const isRejected = db.isRejectedDocument(doc);

    const displaySubject = this.escapeHtml(db.formatMetadataLabel(doc.subject || 'Otras materias', { preserveProperMixed: true }));
    const displayLevel = doc.level ? this.escapeHtml(db.cleanMetadataSpacing(doc.level)) : '';
    const displayTitle = this.escapeHtml(db.formatMetadataLabel(doc.title || 'Documento Jurídico', { preserveProperMixed: true }));
    const displayDesc = this.escapeHtml(db.formatMetadataLabel(doc.description || 'Sin descripción disponible.', { preserveProperMixed: true, sentenceCase: true }));
    const displayAuthor = this.escapeHtml(db.formatMetadataLabel(doc.author || 'Facultad de Derecho', { preserveProperMixed: true }));
    const displayYear = this.escapeHtml(doc.publishYear || db.extractDocumentYear(doc) || 'Sin año');
    const displaySource = this.escapeHtml(db.formatMetadataLabel(doc.source || 'Repositorio Institucional', { preserveProperMixed: true }));
    const displayDocType = this.escapeHtml(db.cleanMetadataSpacing(doc.docType || 'PDF Compartido'));
    const displayStatus = this.escapeHtml(doc.verificationStatus || 'Aprobado');

    return `
      <div class="document-card ${isVerified ? 'card-verified' : ''} ${isPending ? 'card-pending' : ''}">
        <div>
          <div class="document-top-meta">
            <span class="doc-subject-tag">${displaySubject}</span>
            ${displayLevel ? `<span class="doc-level-tag">${displayLevel}</span>` : ''}
            <span class="badge ${
              isVerified ? 'badge-verified' : 
              isPending ? 'badge-pending' : 
              isRejected ? 'badge-rejected' : 'badge-approved'
            }">
              ${isVerified ? '🛡️ Material verificado' : displayStatus}
            </span>
          </div>

          <h3 class="document-title">${displayTitle}</h3>
          <p class="document-desc">${displayDesc}</p>

          <div class="document-meta-list">
            <div class="doc-meta-item">
              <strong>Autor:</strong>
              <span>${displayAuthor}</span>
            </div>
            <div class="doc-meta-item">
              <strong>Año:</strong>
              <span>${displayYear}</span>
            </div>
            <div class="doc-meta-item">
              <strong>Fuente:</strong>
              <span>${displaySource}</span>
            </div>
            <div class="doc-meta-item">
              <strong>Tipo:</strong>
              <span>${displayDocType}</span>
            </div>
          </div>
        </div>

        <div>
          <div class="document-card-actions">
            <button class="btn btn-gold btn-sm" data-btn-view="${doc.id}">
              <span>👁️ Visualizar</span>
            </button>
            <button class="btn btn-secondary btn-sm" data-btn-download="${doc.id}">
              <span>⬇️ Descargar</span>
            </button>
          </div>

          <!-- Acciones de Administración si el rol es Admin -->
          ${auth.isAdmin() ? `
            <div class="admin-card-actions">
              <small style="font-weight: 700; color: var(--color-gold);">Admin:</small>
              ${!isVerified ? `<button class="btn btn-gold btn-sm" data-btn-admin-verify="${doc.id}" title="Verificar">🛡️</button>` : ''}
              <button class="btn btn-secondary btn-sm" data-btn-admin-edit="${doc.id}" title="Editar">✏️</button>
              <button class="btn btn-danger btn-sm" data-btn-admin-delete="${doc.id}" title="Eliminar">🗑️</button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  bindCardActions() {
    // Visualizar Documento
    document.querySelectorAll('[data-btn-view]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-btn-view');
        const doc = await db.getDocumentById(id);
        if (doc) DocumentViewer.open(doc);
      });
    });

    // Descargar Documento
    document.querySelectorAll('[data-btn-download]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-btn-download');
        const doc = await db.getDocumentById(id);
        if (doc) {
          DocumentViewer.currentDoc = doc;
          DocumentViewer.triggerDownload();
        }
      });
    });

    // Clic en tarjeta de materia
    document.querySelectorAll('.subject-card[data-subject-id]').forEach(card => {
      card.addEventListener('click', () => {
        const subId = card.getAttribute('data-subject-id');
        this.currentSubjectFilter = subId;
        this.navigate('materias', { subjectId: subId });
      });
    });

    // Admin Quick Verify
    document.querySelectorAll('[data-btn-admin-verify]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-btn-admin-verify');
        AdminManager.verifyDocument(id);
      });
    });

    // Admin Quick Edit
    document.querySelectorAll('[data-btn-admin-edit]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-btn-admin-edit');
        AdminManager.openEditModal(id);
      });
    });

    // Admin Quick Delete
    document.querySelectorAll('[data-btn-admin-delete]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-btn-admin-delete');
        AdminManager.deleteDocument(id);
      });
    });
  }
}

// Inicialización cuando el DOM esté listo
document.addEventListener('DOMContentLoaded', () => {
  const app = new LegalLibraryApp();
  app.init();
});
