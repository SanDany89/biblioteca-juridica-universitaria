/**
 * student-contributions.js - Sistema de Aportes Moderados de Alumnos ("PDFs Alumnos")
 * - Modal público "+ Aportar PDF / Información" en #estudiantes: permite enviar PDF o enlace
 *   con título, materia activa (o "No estoy seguro / Sugerir materia"), autor, año, descripción
 *   y nombre/correo opcional del alumno.
 * - Todo aporte se guarda SIEMPRE en estado "Pendiente de revisión" (nunca público de entrada).
 * - Panel reutilizable de revisión administrativa para /admin y #admin: revisar PDF/detalles,
 *   asignar/corregir materia, editar metadatos, aprobar (publica con etiqueta verificada)
 *   o rechazar/eliminar contenido inapropiado o spam.
 */

import { db } from './db.js';
import { auth } from './auth.js';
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

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeHttpUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

export class StudentContributionManager {
  static state = {
    initialized: false,
    selectedFile: null,
    rejectTargetDoc: null,
    reviewHost: null,
    onReviewMutated: null,
    pendingDocs: [],
    subjects: []
  };

  static init() {
    if (this.state.initialized) return;
    this.state.initialized = true;

    // Al cerrar sesión admin, desmontar el modal de rechazo/eliminación
    auth.onAuthStateChanged(() => {
      if (!auth.isAdmin()) {
        this.unmountAdminRejectModal();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const rejectModal = document.getElementById('contrib-reject-modal');
      if (rejectModal?.classList.contains('active')) {
        this.closeRejectModal();
        return;
      }
      const contribModal = document.getElementById('student-contribution-modal');
      if (contribModal?.classList.contains('active')) {
        this.close();
      }
    });
  }

  /* ==========================================================================
     MODAL PÚBLICO DE APORTE ESTUDIANTIL (#estudiantes -> "+ Aportar PDF / Información")
     ========================================================================== */

  static ensureContributionModalDOM() {
    let modal = document.getElementById('student-contribution-modal');
    if (modal) return modal;

    const currentYear = new Date().getFullYear();

    const modalHTML = `
      <div id="student-contribution-modal" class="viewer-modal-backdrop" aria-hidden="true">
        <div class="viewer-modal-dialog modal-form-dialog">
          <div class="viewer-modal-header">
            <div class="viewer-header-info">
              <span class="badge badge-student">🎓 Aporte Académico Estudiantil</span>
              <h2 class="viewer-title">Aportar PDF o Información Académica</h2>
              <p class="modal-subtitle">
                Comparte apuntes, guías, leyes o materiales jurídicos con la comunidad ICEP.
              </p>
            </div>
            <button type="button" id="contrib-modal-close" class="btn-close-modal" aria-label="Cerrar">✕</button>
          </div>

          <!-- Formulario de envío -->
          <form id="student-contribution-form" class="modal-form-body" novalidate>
            <div class="alert alert-info" style="margin-bottom: 1.2rem;">
              <span class="alert-icon">🛡️</span>
              <div class="alert-content">
                <strong>Moderación previa obligatoria:</strong>
                <p>
                  Tu aporte se guardará en estado <strong>Pendiente de revisión</strong> y no aparecerá públicamente hasta que un administrador verifique el contenido y confirme su materia.
                </p>
              </div>
            </div>

            <div class="login-error-msg" id="contrib-form-error"></div>

            <div class="form-grid">
              <!-- Título -->
              <div class="form-group full-width">
                <label for="contrib-title" class="form-label">
                  Título del documento o aporte <span class="req">*</span>
                </label>
                <input
                  type="text"
                  id="contrib-title"
                  class="form-input"
                  placeholder="Ej: Apuntes de Obligaciones Civiles o Guía de Juicio de Amparo"
                  maxlength="200"
                  required
                >
              </div>

              <!-- Materia activa o sugerir -->
              <div class="form-group">
                <label for="contrib-materia" class="form-label">
                  Materia <span class="req">*</span>
                </label>
                <select id="contrib-materia" class="form-select" required>
                  <option value="">Cargando materias activas...</option>
                </select>
              </div>

              <!-- Año -->
              <div class="form-group">
                <label for="contrib-year" class="form-label">
                  Año <span class="req">*</span>
                </label>
                <input
                  type="number"
                  id="contrib-year"
                  class="form-input"
                  min="1900"
                  max="2100"
                  value="${currentYear}"
                  placeholder="Ej: ${currentYear}"
                  required
                >
              </div>

              <!-- Campo opcional cuando el alumno selecciona "No estoy seguro / Sugerir materia" -->
              <div class="form-group full-width hidden" id="contrib-suggested-materia-group">
                <label for="contrib-suggested-materia" class="form-label">
                  ¿Qué materia sugieres? (opcional)
                </label>
                <input
                  type="text"
                  id="contrib-suggested-materia"
                  class="form-input"
                  placeholder="Ej: Derecho Penal, Derecho Mercantil, o déjalo vacío para que el administrador la asigne"
                  maxlength="120"
                >
              </div>

              <!-- Autor -->
              <div class="form-group full-width">
                <label for="contrib-author" class="form-label">
                  Autor del material <span class="req">*</span>
                </label>
                <input
                  type="text"
                  id="contrib-author"
                  class="form-input"
                  placeholder="Ej: Nombre del autor, docente o grupo académico"
                  maxlength="160"
                  required
                >
              </div>

              <!-- Descripción breve -->
              <div class="form-group full-width">
                <label for="contrib-description" class="form-label">
                  Descripción breve <span class="req">*</span>
                </label>
                <textarea
                  id="contrib-description"
                  class="form-textarea"
                  rows="3"
                  placeholder="Describe brevemente de qué trata el archivo o la información académica..."
                  maxlength="600"
                  required
                ></textarea>
              </div>

              <!-- Archivo PDF -->
              <div class="form-group full-width">
                <label class="form-label">
                  Archivo PDF <small style="font-weight: 400; color: var(--color-text-muted);">(adjunta PDF o proporciona un enlace abajo)</small>
                </label>
                <div class="file-drop-zone" id="contrib-file-drop-zone">
                  <input type="file" id="contrib-file-input" accept=".pdf,application/pdf" class="file-input-hidden">
                  <div class="drop-zone-content" id="contrib-drop-content">
                    <span class="drop-icon">📄</span>
                    <p class="drop-text"><strong>Haz clic para seleccionar</strong> o arrastra tu archivo PDF aquí</p>
                    <small class="drop-hint">Solo archivos PDF (Máx. 25 MB)</small>
                  </div>
                  <div class="file-preview-card hidden" id="contrib-file-preview">
                    <span class="file-preview-icon">📑</span>
                    <div class="file-preview-details">
                      <strong id="contrib-preview-name">documento.pdf</strong>
                      <span id="contrib-preview-size" class="text-muted">0 KB</span>
                    </div>
                    <button type="button" id="contrib-btn-remove-file" class="btn-remove-file" title="Quitar archivo">✕</button>
                  </div>
                </div>
              </div>

              <!-- Enlace alternativo / adicional -->
              <div class="form-group full-width">
                <label for="contrib-link" class="form-label">
                  Enlace al documento o recurso <small style="font-weight: 400; color: var(--color-text-muted);">(opcional si adjuntas PDF)</small>
                </label>
                <input
                  type="url"
                  id="contrib-link"
                  class="form-input"
                  placeholder="https://... (Drive, repositorio institucional, PDF oficial, etc.)"
                >
              </div>

              <!-- Datos opcionales del alumno -->
              <div class="form-group">
                <label for="contrib-student-name" class="form-label">
                  Tu nombre <small style="font-weight: 400; color: var(--color-text-muted);">(opcional)</small>
                </label>
                <input
                  type="text"
                  id="contrib-student-name"
                  class="form-input"
                  placeholder="Ej: Sofía Ramírez"
                  maxlength="120"
                >
              </div>

              <div class="form-group">
                <label for="contrib-student-email" class="form-label">
                  Tu correo electrónico <small style="font-weight: 400; color: var(--color-text-muted);">(opcional)</small>
                </label>
                <input
                  type="email"
                  id="contrib-student-email"
                  class="form-input"
                  placeholder="correo@ejemplo.com"
                  maxlength="140"
                >
              </div>
            </div>

            <div class="modal-form-footer">
              <button type="button" id="contrib-btn-cancel" class="btn btn-secondary">Cancelar</button>
              <button type="submit" id="contrib-btn-submit" class="btn btn-gold">
                <span>📤 Enviar a revisión</span>
              </button>
            </div>
          </form>

          <!-- Estado de confirmación tras envío -->
          <div id="contrib-success-state" class="modal-form-body hidden">
            <div class="contrib-confirmation-box">
              <div class="contrib-confirmation-icon">🛡️</div>
              <h3>¡Aporte enviado a revisión administrativa!</h3>
              <p>
                Tu archivo / información quedó registrado en estado
                <span class="badge badge-pending">🟡 Pendiente de revisión</span>.
              </p>
              <p class="contrib-confirmation-subtext">
                Un administrador de la Facultad de Derecho revisará el contenido, validará que sea material académico apropiado y confirmará o asignará la materia correspondiente antes de publicarlo en la biblioteca.
              </p>
              <div class="contrib-confirmation-actions">
                <button type="button" id="contrib-btn-send-another" class="btn btn-outline btn-sm">
                  ➕ Enviar otro aporte
                </button>
                <button type="button" id="contrib-btn-done" class="btn btn-gold">
                  Entendido
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    modal = document.getElementById('student-contribution-modal');

    this.bindContributionModalEvents(modal);
    return modal;
  }

  static bindContributionModalEvents(modal) {
    const closeModal = () => this.close();
    document.getElementById('contrib-modal-close')?.addEventListener('click', closeModal);
    document.getElementById('contrib-btn-cancel')?.addEventListener('click', closeModal);
    document.getElementById('contrib-btn-done')?.addEventListener('click', closeModal);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.getElementById('contrib-btn-send-another')?.addEventListener('click', async () => {
      this.resetFormToInputState();
      await this.populateActiveSubjects();
    });

    // Mostrar campo de materia sugerida al elegir "No estoy seguro / Sugerir materia"
    const materiaSelect = document.getElementById('contrib-materia');
    const suggestGroup = document.getElementById('contrib-suggested-materia-group');
    const suggestInput = document.getElementById('contrib-suggested-materia');
    materiaSelect?.addEventListener('change', () => {
      const isSuggest = materiaSelect.value === '__suggest__';
      suggestGroup?.classList.toggle('hidden', !isSuggest);
      if (isSuggest) {
        suggestInput?.focus();
      } else if (suggestInput) {
        suggestInput.value = '';
      }
    });

    // Drag & Drop de PDF
    const dropZone = document.getElementById('contrib-file-drop-zone');
    const fileInput = document.getElementById('contrib-file-input');
    const removeFileBtn = document.getElementById('contrib-btn-remove-file');

    dropZone?.addEventListener('click', (e) => {
      if (e.target !== removeFileBtn && !removeFileBtn?.contains(e.target)) {
        fileInput?.click();
      }
    });

    dropZone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('drag-active');
    });

    dropZone?.addEventListener('dragleave', () => {
      dropZone.classList.remove('drag-active');
    });

    dropZone?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-active');
      if (e.dataTransfer?.files?.[0]) {
        this.handleFileSelected(e.dataTransfer.files[0]);
      }
    });

    fileInput?.addEventListener('change', (e) => {
      if (e.target.files?.[0]) {
        this.handleFileSelected(e.target.files[0]);
      }
    });

    removeFileBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.clearSelectedFile();
    });

    // Envío del formulario
    document.getElementById('student-contribution-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.handleContributionSubmit();
    });
  }

  static handleFileSelected(file) {
    const isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';
    if (!isPdf) {
      this.showFormError('Solo se permiten archivos en formato PDF (.pdf).');
      return;
    }

    if (file.size > 25 * 1024 * 1024) {
      this.showFormError('El archivo PDF supera el límite máximo de 25 MB.');
      return;
    }

    this.clearFormError();
    this.state.selectedFile = file;

    document.getElementById('contrib-drop-content')?.classList.add('hidden');
    document.getElementById('contrib-file-preview')?.classList.remove('hidden');

    const nameEl = document.getElementById('contrib-preview-name');
    const sizeEl = document.getElementById('contrib-preview-size');
    if (nameEl) nameEl.textContent = file.name;
    if (sizeEl) sizeEl.textContent = db.formatBytes(file.size);
  }

  static clearSelectedFile() {
    this.state.selectedFile = null;
    const fileInput = document.getElementById('contrib-file-input');
    if (fileInput) fileInput.value = '';
    document.getElementById('contrib-drop-content')?.classList.remove('hidden');
    document.getElementById('contrib-file-preview')?.classList.add('hidden');
  }

  static showFormError(message) {
    const errEl = document.getElementById('contrib-form-error');
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.add('visible');
    }
  }

  static clearFormError() {
    const errEl = document.getElementById('contrib-form-error');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.remove('visible');
    }
  }

  static resetFormToInputState() {
    document.getElementById('student-contribution-form')?.reset();
    const yearInput = document.getElementById('contrib-year');
    if (yearInput) yearInput.value = String(new Date().getFullYear());
    document.getElementById('contrib-suggested-materia-group')?.classList.add('hidden');
    document.getElementById('student-contribution-form')?.classList.remove('hidden');
    document.getElementById('contrib-success-state')?.classList.add('hidden');
    this.clearSelectedFile();
    this.clearFormError();
  }

  static async populateActiveSubjects() {
    const selectEl = document.getElementById('contrib-materia');
    if (!selectEl) return;

    try {
      const subjects = await db.getAllSubjects();
      const seen = new Set();
      const uniqueSubjects = [];

      subjects.forEach(sub => {
        const displayName = (sub.name || sub.nombre || '').trim();
        const key = normalizeText(displayName);
        if (key && !seen.has(key)) {
          seen.add(key);
          uniqueSubjects.push(displayName);
        }
      });

      selectEl.innerHTML = `
        <option value="">Selecciona una materia...</option>
        ${uniqueSubjects.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}
        <option value="__suggest__">❓ No estoy seguro / Sugerir materia</option>
      `;
    } catch (err) {
      console.warn('[Aportes Alumnos] Error cargando materias activas:', err);
      selectEl.innerHTML = `
        <option value="">Selecciona una opción...</option>
        <option value="__suggest__">❓ No estoy seguro / Sugerir materia</option>
      `;
    }
  }

  static async open() {
    this.init();
    const modal = this.ensureContributionModalDOM();
    if (!modal) return;

    this.resetFormToInputState();
    await this.populateActiveSubjects();

    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    setTimeout(() => document.getElementById('contrib-title')?.focus(), 80);
  }

  static close() {
    const modal = document.getElementById('student-contribution-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }
    this.resetFormToInputState();
  }

  static async handleContributionSubmit() {
    this.clearFormError();

    const title = document.getElementById('contrib-title')?.value.trim() || '';
    const materiaVal = document.getElementById('contrib-materia')?.value || '';
    const suggestedMateria = document.getElementById('contrib-suggested-materia')?.value.trim() || '';
    const author = document.getElementById('contrib-author')?.value.trim() || '';
    const year = document.getElementById('contrib-year')?.value.trim() || '';
    const description = document.getElementById('contrib-description')?.value.trim() || '';
    const rawExternalUrl = document.getElementById('contrib-link')?.value.trim() || '';
    const studentName = document.getElementById('contrib-student-name')?.value.trim() || '';
    const studentEmail = document.getElementById('contrib-student-email')?.value.trim() || '';

    if (!title) {
      this.showFormError('Por favor ingresa el título del documento o aporte.');
      return;
    }
    if (!materiaVal) {
      this.showFormError('Por favor selecciona una materia o elige "No estoy seguro / Sugerir materia".');
      return;
    }
    if (!author) {
      this.showFormError('Por favor indica el autor del material.');
      return;
    }
    if (!/^(19|20)\d{2}$/.test(year)) {
      this.showFormError('Por favor ingresa un año válido de 4 dígitos (por ejemplo: 2026).');
      return;
    }
    if (!description) {
      this.showFormError('Por favor escribe una descripción breve del contenido.');
      return;
    }

    const sanitizedExternalUrl = rawExternalUrl ? sanitizeHttpUrl(rawExternalUrl) : '';
    if (rawExternalUrl && !sanitizedExternalUrl) {
      this.showFormError('El enlace debe ser una URL válida que inicie con https:// o http://.');
      return;
    }

    if (!this.state.selectedFile && !sanitizedExternalUrl) {
      this.showFormError('Adjunta un archivo PDF o proporciona un enlace válido al documento.');
      return;
    }

    if (studentEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail)) {
      this.showFormError('El correo electrónico opcional no tiene un formato válido.');
      return;
    }

    const submitBtn = document.getElementById('contrib-btn-submit');

    try {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>⏳ Enviando aporte a revisión...</span>';
      }

      await db.submitStudentContribution(
        {
          title,
          subject: materiaVal === '__suggest__' ? '' : materiaVal,
          isUnsureMateria: materiaVal === '__suggest__',
          suggestedMateria,
          author,
          year,
          description,
          externalUrl: sanitizedExternalUrl,
          studentName,
          studentEmail
        },
        this.state.selectedFile
      );

      // Mostrar pantalla de confirmación en el modal
      document.getElementById('student-contribution-form')?.classList.add('hidden');
      document.getElementById('contrib-success-state')?.classList.remove('hidden');
      this.clearSelectedFile();

      window.showToast?.('Aporte enviado. Quedó en revisión administrativa antes de publicarse.', 'success');
      window.dispatchEvent(new CustomEvent('databaseChanged', { detail: { table: 'documentos' } }));
    } catch (err) {
      console.error('[Aportes Alumnos] Fallo al enviar aporte:', err);
      this.showFormError(err?.message || 'No se pudo enviar el aporte. Intenta nuevamente.');
      window.showToast?.('No se pudo enviar el aporte a Supabase.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>📤 Enviar a revisión</span>';
      }
    }
  }

  /* ==========================================================================
     PANEL DE REVISIÓN ADMINISTRATIVA DE APORTES PENDIENTES (/admin y #admin)
     ========================================================================== */

  static isStudentContributionDoc(doc) {
    const typeNorm = normalizeText(doc?.docType);
    const sourceNorm = normalizeText(doc?.source);
    return (
      typeNorm.includes('estudiantil') ||
      typeNorm.includes('estudiante') ||
      typeNorm.includes('compartido') ||
      sourceNorm.includes('aporte de alumno') ||
      sourceNorm.includes('aporte estudiantil') ||
      sourceNorm.includes('alumnos')
    );
  }

  static matchActiveSubjectName(doc, subjects) {
    const docSubNorm = normalizeText(doc?.rawSubject || doc?.subject);
    if (!docSubNorm || docSubNorm.startsWith('sugerencia:') || docSubNorm === 'por clasificar') {
      return '';
    }
    const found = subjects.find(s => normalizeText(s.rawName || s.name || s.nombre) === docSubNorm);
    return found ? (found.name || found.nombre) : '';
  }

  /**
   * Renderiza el panel de revisión de aportes pendientes dentro de /admin o #admin.
   * Permite abrir/ver el PDF, asignar/corregir la materia, editar detalles,
   * aprobar (publicando con etiqueta verificada) o rechazar/eliminar.
   */
  static async renderAdminReviewPanel(container, { onMutated = null, docs = null, subjects = null } = {}) {
    if (!container || !auth.isAdmin()) return;
    this.init();
    this.state.reviewHost = container;
    this.state.onReviewMutated = onMutated;

    let allDocs = docs;
    let activeSubjects = subjects;

    if (!allDocs || !activeSubjects) {
      container.innerHTML = `
        <div class="tribunales-state-card" style="padding: 2rem 1.5rem;">
          <div class="tribunales-spinner" aria-hidden="true"></div>
          <h3>Cargando cola de revisión...</h3>
          <p>Consultando aportes pendientes en Supabase.</p>
        </div>
      `;
      const [fetchedDocs, fetchedSubjects] = await Promise.all([
        db.getAllDocuments(),
        db.getAllSubjects()
      ]);
      allDocs = fetchedDocs;
      activeSubjects = fetchedSubjects;
    }

    const pendingDocs = (Array.isArray(allDocs) ? allDocs : []).filter(d => db.isPendingDocument(d));
    this.state.pendingDocs = pendingDocs;
    this.state.subjects = Array.isArray(activeSubjects) ? activeSubjects : [];

    if (pendingDocs.length === 0) {
      container.innerHTML = `
        <div class="admin-review-panel">
          <div class="admin-tribunales-header">
            <div>
              <h3 class="admin-tribunales-title">📋 Revisión de Aportes de Alumnos (Pendientes)</h3>
              <p class="admin-tribunales-subtitle">
                Los envíos desde "PDFs Alumnos" llegan aquí antes de hacerse públicos.
              </p>
            </div>
            <span class="badge badge-approved">0 pendientes</span>
          </div>
          <div class="tribunales-state-card" style="padding: 2.25rem 1.5rem;">
            <span class="tribunales-state-icon">🎉</span>
            <h3>¡No hay aportes pendientes de revisión!</h3>
            <p>Todos los documentos y aportes estudiantiles han sido revisados y procesados.</p>
          </div>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="admin-review-panel">
        <div class="admin-tribunales-header">
          <div>
            <h3 class="admin-tribunales-title">📋 Revisión de Aportes de Alumnos (Pendientes)</h3>
            <p class="admin-tribunales-subtitle">
              Revisa cada PDF, corrige o asigna su materia oficial y elige <strong>Aprobar</strong> (publica verificado) o <strong>Rechazar / Eliminar</strong>.
            </p>
          </div>
          <span class="badge badge-pending">🟡 ${pendingDocs.length} ${pendingDocs.length === 1 ? 'pendiente' : 'pendientes'}</span>
        </div>

        <div class="pending-review-list">
          ${pendingDocs.map(doc => {
            const safeId = escapeHtml(String(doc.id));
            const matchedSubject = this.matchActiveSubjectName(doc, this.state.subjects);
            const rawSubjectLabel = doc.rawSubject || doc.subject || 'Por clasificar';
            const needsSubjectAssignment = !matchedSubject;
            const isStudentOrigin = this.isStudentContributionDoc(doc);
            const safeUrl = sanitizeHttpUrl(doc.downloadUrl);

            return `
              <article class="pending-review-card" data-pending-doc-id="${safeId}">
                <div class="pending-review-card-top">
                  <div class="pending-review-badges">
                    <span class="badge badge-pending">🟡 Pendiente de revisión</span>
                    ${isStudentOrigin ? '<span class="badge badge-student">🎓 PDFs Alumnos</span>' : ''}
                    ${needsSubjectAssignment ? '<span class="badge badge-rejected">⚠️ Revisar materia</span>' : ''}
                  </div>
                  <span class="pending-review-date">
                    Año: <strong>${escapeHtml(doc.publishYear || db.extractDocumentYear(doc) || 'Sin año')}</strong> • Enviado: ${escapeHtml(doc.publishDate || '')}
                  </span>
                </div>

                <h4 class="pending-review-title">${escapeHtml(doc.title)}</h4>
                <p class="pending-review-desc">${escapeHtml(doc.description || 'Sin descripción.')}</p>

                <div class="pending-review-meta-grid">
                  <div><strong>Autor:</strong> ${escapeHtml(doc.author)}</div>
                  <div><strong>Remitente / Fuente:</strong> ${escapeHtml(doc.source)}</div>
                  <div><strong>Tipo:</strong> ${escapeHtml(doc.docType)} (${escapeHtml(doc.fileSize || 'PDF')})</div>
                </div>

                <div class="pending-review-controls">
                  <div class="pending-review-subject-box">
                    <label for="review-materia-${safeId}" class="form-label" style="margin-bottom: 0.3rem; font-size: 0.82rem;">
                      Asignar / corregir materia antes de aprobar:
                    </label>
                    <select
                      id="review-materia-${safeId}"
                      class="form-select admin-tribunal-cat-select"
                      data-review-materia-select="${safeId}"
                    >
                      <option value="">— Selecciona una materia oficial —</option>
                      ${this.state.subjects.map(sub => {
                        const subName = sub.name || sub.nombre;
                        const isSelected = matchedSubject && normalizeText(subName) === normalizeText(matchedSubject);
                        return `<option value="${escapeHtml(subName)}" ${isSelected ? 'selected' : ''}>${escapeHtml(subName)}</option>`;
                      }).join('')}
                    </select>
                    ${needsSubjectAssignment ? `
                      <small class="admin-tribunal-inferred-note" style="margin-top: 0.35rem; display: inline-block;">
                        💡 Indicación del alumno: <strong>${escapeHtml(rawSubjectLabel)}</strong>
                      </small>
                    ` : ''}
                  </div>

                  <div class="pending-review-actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-review-action="view" data-id="${safeId}" title="Abrir visor para revisar contenido">
                      👁️ Revisar PDF
                    </button>
                    ${safeUrl ? `
                      <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" title="Abrir archivo o enlace en pestaña nueva">
                        🔗 Abrir enlace ↗
                      </a>
                    ` : ''}
                    <button type="button" class="btn btn-secondary btn-sm" data-review-action="edit" data-id="${safeId}" title="Editar título, autor, año, materia o descripción">
                      ✏️ Editar
                    </button>
                    <button type="button" class="btn btn-gold btn-sm" data-review-action="approve-verify" data-id="${safeId}" title="Publicar en la biblioteca con la materia asignada y etiqueta verificada">
                      ✅ Aprobar
                    </button>
                    <button type="button" class="btn btn-danger btn-sm" data-review-action="reject-delete" data-id="${safeId}" title="Rechazar o eliminar contenido inapropiado o spam">
                      🗑️ Rechazar / Eliminar
                    </button>
                  </div>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;

    this.bindAdminReviewEvents(container);
  }

  static bindAdminReviewEvents(container) {
    if (!auth.isAdmin()) return;

    // 1. Revisar PDF / Detalles
    container.querySelectorAll('[data-review-action="view"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const doc = this.state.pendingDocs.find(d => String(d.id) === String(id)) || await db.getDocumentById(id);
        if (doc) {
          DocumentViewer.init();
          DocumentViewer.open(doc);
        }
      });
    });

    // 2. Editar metadatos completos (título, materia, autor, año, descripción)
    container.querySelectorAll('[data-review-action="edit"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        AdminManager.init();
        await AdminManager.openEditModal(id);
      });
    });

    // 3. Aprobar (publica con su materia asignada y etiqueta verificada)
    container.querySelectorAll('[data-review-action="approve-verify"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const doc = this.state.pendingDocs.find(d => String(d.id) === String(id));
        const selectEl = container.querySelector(`[data-review-materia-select="${CSS.escape(String(id))}"]`);
        const assignedMateria = selectEl?.value?.trim() || '';

        if (!assignedMateria) {
          window.showToast?.('Selecciona o asigna una materia oficial antes de aprobar este aporte.', 'warning');
          selectEl?.focus();
          return;
        }

        try {
          btn.disabled = true;
          btn.innerHTML = '<span>⏳ Aprobando...</span>';

          await db.updateDocument(id, {
            subject: assignedMateria,
            verificationStatus: 'Material verificado'
          });

          window.showToast?.(`"${doc?.title || 'Aporte'}" aprobado y publicado en ${assignedMateria} 🛡️`, 'success');
          await this.notifyAdminReviewMutated();
        } catch (err) {
          console.error('[Revisión Aportes] Error al aprobar:', err);
          window.showToast?.(`Error al aprobar aporte: ${err?.message || 'Error desconocido'}`, 'error');
        } finally {
          btn.disabled = false;
          btn.innerHTML = '<span>✅ Aprobar</span>';
        }
      });
    });

    // 4. Rechazar / Eliminar (abre modal de confirmación con opción Eliminar o Rechazar)
    container.querySelectorAll('[data-review-action="reject-delete"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        const doc = this.state.pendingDocs.find(d => String(d.id) === String(id));
        if (doc) {
          this.openRejectModal(doc);
        }
      });
    });
  }

  /* ==========================================================================
     MODAL ADMINISTRATIVO: RECHAZAR O ELIMINAR APORTE PENDIENTE
     ========================================================================== */

  static ensureAdminRejectModalDOM() {
    if (!auth.isAdmin()) return null;

    let modal = document.getElementById('contrib-reject-modal');
    if (modal) return modal;

    const modalHTML = `
      <div id="contrib-reject-modal" class="viewer-modal-backdrop" aria-hidden="true">
        <div class="viewer-modal-dialog login-modal-dialog">
          <div class="viewer-modal-header">
            <div class="viewer-header-info">
              <span class="badge badge-rejected">🛡️ Moderación de Contenido</span>
              <h2 class="viewer-title">Rechazar o Eliminar Aporte</h2>
            </div>
            <button type="button" id="contrib-reject-close" class="btn-close-modal" aria-label="Cerrar">✕</button>
          </div>

          <div class="modal-form-body">
            <p style="font-size: 0.95rem; color: var(--color-text-main); margin-bottom: 0.75rem;">
              ¿Qué acción deseas tomar con <strong id="contrib-reject-title"></strong>?
            </p>
            <p style="font-size: 0.85rem; color: var(--color-text-muted); margin-bottom: 1.25rem;">
              Si el archivo contiene spam, material irrelevante o contenido inapropiado/explícito, se recomienda <strong>Eliminar definitivamente</strong> para borrarlo de Supabase y del almacenamiento.
            </p>

            <div class="contrib-reject-actions-stack">
              <button type="button" id="contrib-reject-btn-delete" class="btn btn-danger" style="width: 100%;">
                <span>🗑️ Eliminar definitivamente (Recomendado para spam/inapropiado)</span>
              </button>
              <button type="button" id="contrib-reject-btn-mark" class="btn btn-outline" style="width: 100%; border-color: #b91c1c; color: #991b1b;">
                <span>🔴 Solo marcar como Rechazado (mantener oculto)</span>
              </button>
              <button type="button" id="contrib-reject-btn-cancel" class="btn btn-secondary" style="width: 100%;">
                Cancelar
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    modal = document.getElementById('contrib-reject-modal');

    const closeReject = () => this.closeRejectModal();
    document.getElementById('contrib-reject-close')?.addEventListener('click', closeReject);
    document.getElementById('contrib-reject-btn-cancel')?.addEventListener('click', closeReject);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeReject();
    });

    document.getElementById('contrib-reject-btn-delete')?.addEventListener('click', async () => {
      await this.executeRejectAction('delete');
    });

    document.getElementById('contrib-reject-btn-mark')?.addEventListener('click', async () => {
      await this.executeRejectAction('reject');
    });

    return modal;
  }

  static unmountAdminRejectModal() {
    const modal = document.getElementById('contrib-reject-modal');
    if (modal) {
      modal.remove();
      document.body.style.overflow = '';
    }
    this.state.rejectTargetDoc = null;
  }

  static openRejectModal(doc) {
    if (!auth.isAdmin() || !doc) return;
    const modal = this.ensureAdminRejectModalDOM();
    if (!modal) return;

    this.state.rejectTargetDoc = doc;
    const titleEl = document.getElementById('contrib-reject-title');
    if (titleEl) titleEl.textContent = `"${doc.title || 'este aporte'}"`;

    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  static closeRejectModal() {
    const modal = document.getElementById('contrib-reject-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }
    this.state.rejectTargetDoc = null;
  }

  static async executeRejectAction(action) {
    if (!auth.isAdmin() || !this.state.rejectTargetDoc) return;
    const target = this.state.rejectTargetDoc;
    const deleteBtn = document.getElementById('contrib-reject-btn-delete');
    const markBtn = document.getElementById('contrib-reject-btn-mark');

    try {
      if (deleteBtn) deleteBtn.disabled = true;
      if (markBtn) markBtn.disabled = true;

      if (action === 'delete') {
        await db.deleteDocument(target.id);
        window.showToast?.(`Aporte "${target.title}" eliminado permanentemente.`, 'info');
      } else {
        await db.updateDocument(target.id, { verificationStatus: 'Rechazado' });
        window.showToast?.(`Aporte "${target.title}" marcado como Rechazado (oculto).`, 'info');
      }

      this.closeRejectModal();
      await this.notifyAdminReviewMutated();
    } catch (err) {
      console.error('[Revisión Aportes] Error al moderar:', err);
      window.showToast?.(`No se pudo completar la acción: ${err?.message || 'Error'}`, 'error');
    } finally {
      if (deleteBtn) deleteBtn.disabled = false;
      if (markBtn) markBtn.disabled = false;
    }
  }

  static async notifyAdminReviewMutated() {
    window.dispatchEvent(new CustomEvent('databaseChanged', { detail: { table: 'documentos' } }));

    if (this.state.reviewHost && document.body.contains(this.state.reviewHost)) {
      await this.renderAdminReviewPanel(this.state.reviewHost, {
        onMutated: this.state.onReviewMutated
      });
    }

    if (typeof this.state.onReviewMutated === 'function') {
      try {
        await this.state.onReviewMutated(this.state.pendingDocs);
      } catch (err) {
        console.warn('[Revisión Aportes] Error en callback onReviewMutated:', err);
      }
    }
  }
}
