/**
 * db.js - Motor de Base de Datos en Nube con Supabase
 * Fuente ÚNICA de verdad: todas las materias y documentos se leen y escriben
 * directamente en las tablas 'materias' y 'documentos' de Supabase en tiempo real.
 * No se usan arrays estáticos, localStorage ni IndexedDB como fuentes de datos.
 */

import { getSupabase, STORAGE_BUCKET, TABLE_DOCUMENTS, TABLE_SUBJECTS, TABLE_TRIBUNALES } from './supabase-config.js';

class LegalDatabase {
  constructor() {
    this.isReady = false;
    this.realtimeChannel = null;
    this.tribunalesHasCategoriaColumn = false;
    this.initPromise = this.init();
  }

  async init() {
    // Limpiar cualquier residuo estático obsoleto del localStorage e IndexedDB
    this.clearStaleLocalData();
    this.isReady = true;
    return this;
  }

  /**
   * Limpia del localStorage y de IndexedDB todos los datos estáticos de materias
   * y documentos sembrados en versiones anteriores, para forzar la lectura desde Supabase.
   */
  clearStaleLocalData() {
    const staleKeys = [
      'bju_documents',
      'bju_subjects',
      'bju_db_seeded'
    ];
    staleKeys.forEach(key => {
      try {
        if (localStorage.getItem(key) !== null) {
          localStorage.removeItem(key);
        }
      } catch (e) {
        // Ignorar en entornos restrictivos
      }
    });

    if (typeof window !== 'undefined' && window.indexedDB) {
      try {
        const req = indexedDB.deleteDatabase('BibliotecaJuridicaUniversitariaDB');
        req.onerror = () => {};
        req.onsuccess = () => {};
      } catch (e) {
        // Ignorar
      }
    }
  }

  /* ==========================================================================
     SUPABASE STORAGE: SUBIDA DE ARCHIVOS PDF DIRECTA
     ========================================================================== */

  /**
   * Sube un archivo PDF directamente al bucket 'documentos-pdf' en Supabase Storage.
   * Permite indicar una subcarpeta (ej. 'aportes-pendientes' para aportes estudiantiles moderados).
   * @param {File|Blob} file Archivo binario PDF
   * @param {{ folder?: string }} [options]
   * @returns {Promise<{ filePath: string, publicUrl: string }>}
   */
  async uploadPdfToStorage(file, { folder = '' } = {}) {
    const supabase = getSupabase();
    if (!supabase) {
      throw new Error('Supabase no está configurado o el cliente no está disponible.');
    }

    const cleanName = (file.name || 'documento.pdf')
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9._-]/g, '_');

    const timestamp = Date.now();
    const cleanFolder = String(folder || '').replace(/^\/+|\/+$/g, '');
    const filePath = cleanFolder ? `${cleanFolder}/${timestamp}_${cleanName}` : `${timestamp}_${cleanName}`;

    console.log(`[Supabase Storage] Subiendo PDF a bucket '${STORAGE_BUCKET}': ${filePath}`);

    const { data, error } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(filePath, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: 'application/pdf'
      });

    if (error) {
      console.error('[Supabase Storage] Error al subir archivo:', error);
      throw error;
    }

    const { data: publicUrlData } = supabase.storage
      .from(STORAGE_BUCKET)
      .getPublicUrl(filePath);

    const publicUrl = publicUrlData?.publicUrl || '';
    console.log('[Supabase Storage] PDF subido con éxito. URL Pública:', publicUrl);

    return {
      filePath,
      publicUrl
    };
  }

  /**
   * Elimina de Supabase Storage un archivo ubicado en 'aportes-pendientes/' (uso administrativo).
   */
  async deletePendingStorageFileByUrl(fileUrl) {
    const supabase = getSupabase();
    if (!supabase || !fileUrl) return false;
    try {
      const marker = `/storage/v1/object/public/${STORAGE_BUCKET}/`;
      const idx = String(fileUrl).indexOf(marker);
      if (idx === -1) return false;
      const filePath = decodeURIComponent(String(fileUrl).slice(idx + marker.length).split('?')[0]);
      if (!filePath.startsWith('aportes-pendientes/')) return false;
      const { error } = await supabase.storage.from(STORAGE_BUCKET).remove([filePath]);
      if (error) {
        console.warn('[Supabase Storage] No se pudo borrar archivo pendiente:', error.message);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[Supabase Storage] Excepción borrando archivo pendiente:', err);
      return false;
    }
  }

  /* ==========================================================================
     ESTADOS DE DOCUMENTOS Y FORMATEO UNIFORME DE METADATOS
     ========================================================================== */

  normalizeStatusText(status) {
    return String(status || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  isVerifiedDocument(doc) {
    const norm = this.normalizeStatusText(doc?.verificationStatus || doc?.estado);
    return Boolean(doc?.isVerified) || norm === 'material verificado' || norm === 'verificado';
  }

  isPendingDocument(doc) {
    const norm = this.normalizeStatusText(doc?.verificationStatus || doc?.estado);
    return norm.includes('pendiente');
  }

  isRejectedDocument(doc) {
    const norm = this.normalizeStatusText(doc?.verificationStatus || doc?.estado);
    return norm.includes('rechazado');
  }

  /**
   * Un documento es visible en vistas públicas solo si está Aprobado o Material verificado.
   * Excluye documentos "Pendiente de revisión" y "Rechazado".
   */
  isPublicDocument(doc) {
    const norm = this.normalizeStatusText(doc?.verificationStatus || doc?.estado);
    if (!norm) return true;
    if (norm.includes('pendiente') || norm.includes('rechazado')) return false;
    return norm === 'aprobado' || norm === 'material verificado' || norm === 'verificado';
  }

  /**
   * Calcula dinámicamente la cantidad real de materias activas/disponibles
   * (sin duplicados por mayúsculas/acentos y considerando materias registradas
   * más materias presentes en documentos públicos vigentes).
   */
  countActiveSubjects(subjects = [], publicDocs = []) {
    const normalizeKey = (str) => String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const unique = new Set();

    (Array.isArray(subjects) ? subjects : []).forEach(sub => {
      const label = normalizeKey(sub?.nombre || sub?.name);
      if (label) unique.add(label);
    });

    (Array.isArray(publicDocs) ? publicDocs : []).forEach(doc => {
      if (!this.isPublicDocument(doc)) return;
      const label = normalizeKey(doc?.subject || doc?.materia);
      if (label && label !== 'otras materias') {
        unique.add(label);
      }
    });

    return unique.size;
  }

  /**
   * Limpia espacios pegados o redundantes sin romper URLs ni abreviaturas comunes.
   */
  cleanMetadataSpacing(text) {
    if (text === null || text === undefined) return '';
    let value = String(text).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!value) return '';

    // Separar signos de puntuación pegados a palabras (ej. "Civil.El" -> "Civil. El"),
    // respetando correos electrónicos, URLs y extensiones de archivo (.pdf, .edu.mx, etc.)
    value = value
      .split(' ')
      .map(token => {
        if (/@|:\/\/|\.(pdf|mx|com|org|edu|gob|net)\b/i.test(token)) {
          return token;
        }
        let t = token.replace(/([,;:])([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9])/g, '$1 $2');
        t = t.replace(/([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{3,})\.([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{2,})/g, '$1. $2');
        t = t.replace(/([A-Za-zÁÉÍÓÚÜÑáéíóúüñ])((?:19|20)\d{2})\b/g, '$1 $2');
        t = t.replace(/\b((?:19|20)\d{2})([A-Za-zÁÉÍÓÚÜÑáéíóúüñ])/g, '$1 $2');
        return t;
      })
      .join(' ');
    return value.replace(/\s{2,}/g, ' ').trim();
  }

  /**
   * Formatea metadatos jurídicos en español con capitalización uniforme y acentos correctos,
   * conservando intactos nombres propios ya escritos correctamente (ej. "Daniel Eduardo Carrizosa Cupich").
   */
  formatMetadataLabel(raw, { preserveProperMixed = true, sentenceCase = false } = {}) {
    const cleaned = this.cleanMetadataSpacing(raw);
    if (!cleaned) return '';

    const acronyms = new Set([
      'ICEP', 'SCJN', 'CPEUM', 'DOF', 'POE', 'CNPCYF', 'PDF', 'PDFS', 'ONU', 'OEA', 'CDMX', 'FGED', 'DGO'
    ]);
    const minorWords = new Set([
      'de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'o', 'u', 'en', 'a', 'al', 'para', 'por', 'con', 'sin', 'sobre', 'ante', 'bajo', 'entre'
    ]);
    const knownCorrections = {
      'anonimo': 'Anónimo',
      'constitucion': 'Constitución',
      'codigo': 'Código',
      'politica': 'Política',
      'politico': 'Político',
      'camara': 'Cámara',
      'federacion': 'Federación',
      'migracion': 'Migración',
      'organica': 'Orgánica',
      'proteccion': 'Protección',
      'juridico': 'Jurídico',
      'juridica': 'Jurídica',
      'publica': 'Pública',
      'publico': 'Público',
      'congrso': 'Congreso',
      'lucenciaturas': 'Licenciaturas',
      'regitral': 'Registral'
    };

    const lettersOnly = cleaned.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
    const isAllUpper = lettersOnly.length > 0 && lettersOnly === lettersOnly.toUpperCase();
    const isAllLower = lettersOnly.length > 0 && lettersOnly === lettersOnly.toLowerCase();

    const applyKnownWordFix = (token, idx, forceTitle) => {
      const match = token.match(/^([^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]*)([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9-]+)([^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]*)$/);
      if (!match) return token;
      const [, prefix, core, suffix] = match;
      const upper = core.toUpperCase();
      const lowerNorm = core.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

      if (acronyms.has(upper)) {
        return `${prefix}${upper === 'PDFS' ? 'PDFs' : upper === 'CNPCYF' ? 'CNPCyF' : upper === 'DGO' ? 'Dgo' : upper}${suffix}`;
      }

      if (knownCorrections[lowerNorm]) {
        const corrected = knownCorrections[lowerNorm];
        if (!forceTitle && sentenceCase && idx > 0 && !/^(Congreso|Licenciaturas)$/i.test(corrected)) {
          return `${prefix}${corrected.toLowerCase()}${suffix}`;
        }
        return `${prefix}${corrected}${suffix}`;
      }

      if (!forceTitle) return token;

      const lower = core.toLowerCase();
      if (idx > 0 && minorWords.has(lower)) {
        return `${prefix}${lower}${suffix}`;
      }
      return `${prefix}${lower.charAt(0).toUpperCase()}${lower.slice(1)}${suffix}`;
    };

    const tokens = cleaned.split(' ');

    if (sentenceCase && (isAllUpper || isAllLower)) {
      const rebuilt = tokens.map((tok, idx) => {
        const match = tok.match(/^([^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]*)([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9-]+)([^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]*)$/);
        if (!match) return tok;
        const [, prefix, core, suffix] = match;
        const upper = core.toUpperCase();
        const lowerNorm = core.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (acronyms.has(upper)) return `${prefix}${upper}${suffix}`;
        if (knownCorrections[lowerNorm]) {
          const fixed = knownCorrections[lowerNorm];
          return `${prefix}${idx === 0 ? fixed : fixed.toLowerCase()}${suffix}`;
        }
        const lower = core.toLowerCase();
        const capitalized = idx === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
        return `${prefix}${capitalized}${suffix}`;
      });
      return rebuilt.join(' ');
    }

    const shouldTitleCase = isAllUpper || isAllLower || !preserveProperMixed;
    let startOfClause = true;
    return tokens.map((tok, idx) => {
      const formatted = applyKnownWordFix(tok, startOfClause ? 0 : idx, shouldTitleCase);
      startOfClause = /[.:\-–—]$/.test(tok);
      return formatted;
    }).join(' ');
  }

  /**
   * Extrae el año (4 dígitos) del documento a partir de fecha_publicacion, anio, fecha o created_at.
   */
  extractDocumentYear(row) {
    const candidates = [
      row?.anio,
      row?.year,
      row?.fecha_publicacion,
      row?.fecha,
      row?.publishDate,
      row?.created_at
    ];

    for (const candidate of candidates) {
      if (candidate === null || candidate === undefined || candidate === '') continue;
      const str = String(candidate).trim();
      const yearMatch = str.match(/\b((?:19|20)\d{2})\b/);
      if (yearMatch) return yearMatch[1];
      const parsed = new Date(str);
      if (!Number.isNaN(parsed.getTime())) {
        return String(parsed.getFullYear());
      }
    }

    return '';
  }

  /* ==========================================================================
     MAPEO DE REGISTROS SUPABASE -> MODELO UNIFICADO
     ========================================================================== */
  mapSupabaseDoc(row) {
    const rawTitle = row.titulo || row.title || 'Documento Jurídico';
    const rawSubject = row.materia || row.subject || 'Otras materias';
    const category = row.categoria || row.category || row.docType || 'PDF Compartido';
    const url = row.url || row.download_url || row.file_url || row.downloadUrl || '#';
    const rawAuthor = row.autor || row.author || 'Facultad de Derecho';
    const rawDescription = row.descripcion || row.description || 'Documento disponible para consulta y descarga académica.';
    const rawSource = row.fuente || row.source || 'Repositorio Supabase';
    const status = row.estado || row.verification_status || row.verificationStatus || 'Aprobado';

    const title = this.formatMetadataLabel(rawTitle, { preserveProperMixed: true });
    const subject = this.formatMetadataLabel(rawSubject, { preserveProperMixed: true });
    const author = this.formatMetadataLabel(rawAuthor, { preserveProperMixed: true });
    const source = this.formatMetadataLabel(rawSource, { preserveProperMixed: true });
    const description = this.formatMetadataLabel(rawDescription, { preserveProperMixed: true, sentenceCase: true });

    const publishDate = row.created_at 
      ? new Date(row.created_at).toISOString().split('T')[0] 
      : (row.fecha_publicacion || row.fecha || row.publishDate || new Date().toISOString().split('T')[0]);
    const publishYear = this.extractDocumentYear(row);

    let keywords = [];
    if (Array.isArray(row.palabras_clave)) keywords = row.palabras_clave;
    else if (Array.isArray(row.keywords)) keywords = row.keywords;
    else if (typeof row.palabras_clave === 'string') keywords = row.palabras_clave.split(',').map(k => k.trim()).filter(Boolean);
    else if (typeof row.keywords === 'string') keywords = row.keywords.split(',').map(k => k.trim()).filter(Boolean);

    const subjectId = row.subject_id || row.subjectId || rawSubject.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, '_');

    const statusNorm = this.normalizeStatusText(status);

    return {
      id: row.id !== undefined && row.id !== null ? String(row.id) : `supa-${Math.random().toString(36).substr(2, 9)}`,
      isSupabase: true,
      title,
      rawTitle,
      subject,
      rawSubject,
      subjectId,
      author,
      rawAuthor,
      publishDate,
      publishYear,
      lastUpdate: publishDate,
      docType: this.cleanMetadataSpacing(category),
      level: row.nivel || row.level || 'Aporte Académico',
      description,
      rawDescription,
      keywords,
      source,
      rawSource,
      verificationStatus: status,
      isVerified: statusNorm === 'material verificado' || statusNorm === 'verificado',
      isPending: statusNorm.includes('pendiente'),
      isPublic: this.isPublicDocument({ verificationStatus: status }),
      fileSize: row.tamano || row.file_size || row.fileSize || 'PDF',
      fileType: 'PDF',
      downloadUrl: url,
      officialUrl: url,
      fileBlobData: null,
      fileName: row.archivo_nombre || row.file_name || `${title}.pdf`,
      studentSubmitter: this.formatMetadataLabel(row.estudiante || row.student_submitter || rawAuthor, { preserveProperMixed: true }),
      featured: Boolean(row.destacado || row.featured)
    };
  }

  /* ==========================================================================
     CONSULTA DE DOCUMENTOS (EXCLUSIVAMENTE SUPABASE)
     ========================================================================== */

  /**
   * Obtiene la lista completa de documentos EXCLUSIVAMENTE desde la tabla
   * 'documentos' de Supabase.
   */
  async getAllDocuments() {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      console.warn('[Supabase DB] Supabase no disponible. No se pueden cargar documentos.');
      return [];
    }

    try {
      const { data, error } = await supabase
        .from(TABLE_DOCUMENTS)
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('[Supabase DB] Error consultando tabla documentos:', error.message);
        return [];
      }

      return Array.isArray(data) ? data.map(row => this.mapSupabaseDoc(row)) : [];
    } catch (err) {
      console.warn('[Supabase DB] Fallo al conectar con Supabase para listar documentos:', err);
      return [];
    }
  }

  /**
   * Obtener documento por ID EXCLUSIVAMENTE desde Supabase
   */
  async getDocumentById(id) {
    await this.initPromise;
    const supabase = getSupabase();
    if (!supabase) return null;

    try {
      const { data, error } = await supabase
        .from(TABLE_DOCUMENTS)
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (error) {
        // Si no se encuentra por select directo, buscar en lista general
        const all = await this.getAllDocuments();
        return all.find(d => String(d.id) === String(id)) || null;
      }

      return data ? this.mapSupabaseDoc(data) : null;
    } catch (err) {
      const all = await this.getAllDocuments();
      return all.find(d => String(d.id) === String(id)) || null;
    }
  }

  /* ==========================================================================
     AGREGAR DOCUMENTO (SUBE PDF A STORAGE Y GUARDA EN TABLA 'DOCUMENTOS')
     ========================================================================== */
  async addDocument(documentData, file = null) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con Supabase. Verifica tu red.');
    }

    let publicUrl = documentData.downloadUrl || '#';
    let uploadedFileName = file ? file.name : (documentData.fileName || 'documento.pdf');
    let fileSizeStr = file ? this.formatBytes(file.size) : (documentData.fileSize || 'N/A');

    // 1. Subida a Supabase Storage
    if (file) {
      try {
        const uploadResult = await this.uploadPdfToStorage(file);
        publicUrl = uploadResult.publicUrl;
      } catch (uploadErr) {
        console.error('[Supabase Storage] Error al subir PDF:', uploadErr);
        throw new Error(`Error en el almacenamiento de Supabase: ${uploadErr.message || 'Verifica que el bucket "documentos-pdf" exista y sea público.'}`);
      }
    }

    const docType = documentData.docType || 'PDF Compartido por Administrador';
    const status = documentData.verificationStatus || 'Material verificado';

    // 2. Inserción en la tabla 'documentos' de Supabase
    const payload = {
      titulo: documentData.title,
      materia: documentData.subject,
      categoria: docType,
      url: publicUrl,
      autor: documentData.author,
      descripcion: documentData.description || '',
      fuente: documentData.source || 'Facultad de Derecho',
      estado: status
    };

    const { data, error } = await supabase
      .from(TABLE_DOCUMENTS)
      .insert([payload])
      .select();

    if (error) {
      console.error('[Supabase DB] Error al insertar documento en Supabase:', error.message);
      throw new Error(`Error al registrar documento en Supabase: ${error.message}`);
    }

    const savedRecord = data && data[0] ? data[0] : payload;
    return this.mapSupabaseDoc(savedRecord);
  }

  /**
   * Envía un aporte estudiantil desde "PDFs Alumnos" (#estudiantes).
   * SIEMPRE fuerza el estado 'Pendiente de revisión' para garantizar moderación previa.
   */
  async submitStudentContribution(contributionData, file = null) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con Supabase. Verifica tu red e intenta nuevamente.');
    }

    let finalUrl = (contributionData.externalUrl || '').trim();
    let sizeLabel = finalUrl ? 'Enlace externo' : 'PDF';

    // 1. Subir PDF a la carpeta dedicada 'aportes-pendientes/' si se adjuntó archivo
    if (file) {
      try {
        const uploadResult = await this.uploadPdfToStorage(file, { folder: 'aportes-pendientes' });
        finalUrl = uploadResult.publicUrl;
        sizeLabel = this.formatBytes(file.size);
      } catch (uploadErr) {
        console.error('[Aportes Alumnos] Error subiendo PDF a Storage:', uploadErr);
        const msg = uploadErr?.message || '';
        if (/row-level security|policy|unauthorized|forbidden|403/i.test(msg)) {
          throw new Error('El almacenamiento de Supabase requiere habilitar la política de subida en la carpeta "aportes-pendientes/" (consulta supabase_aportes_rls.sql).');
        }
        throw new Error(`No se pudo subir el archivo PDF: ${msg || 'verifica el archivo e intenta de nuevo.'}`);
      }
    }

    if (!finalUrl) {
      throw new Error('Debes adjuntar un archivo PDF o proporcionar un enlace válido.');
    }

    // Construir etiqueta de fuente/remitente opcional
    const studentName = (contributionData.studentName || '').trim();
    const studentEmail = (contributionData.studentEmail || '').trim();
    let sourceLabel = 'Aporte estudiantil (Anónimo)';
    if (studentName && studentEmail) {
      sourceLabel = `Aporte de alumno: ${studentName} (${studentEmail})`;
    } else if (studentName) {
      sourceLabel = `Aporte de alumno: ${studentName}`;
    } else if (studentEmail) {
      sourceLabel = `Aporte de alumno (${studentEmail})`;
    }

    // Construir fecha de publicación segura (YYYY-01-01 compatible con columnas DATE y TEXT)
    const cleanYear = String(contributionData.year || '').trim().match(/^(19|20)\d{2}$/)?.[0] || String(new Date().getFullYear());
    const fechaPublicacion = `${cleanYear}-01-01`;

    // Materia seleccionada o sugerencia si eligió "No estoy seguro / Sugerir materia"
    const suggestedMateria = (contributionData.suggestedMateria || '').trim();
    const materiaValue = contributionData.isUnsureMateria
      ? (suggestedMateria ? `Sugerencia: ${suggestedMateria}` : 'Por clasificar')
      : (contributionData.subject || 'Por clasificar').trim();

    let descriptionText = (contributionData.description || '').trim();
    if (file && contributionData.externalUrl && contributionData.externalUrl.trim()) {
      descriptionText = `${descriptionText}\nReferencia adicional: ${contributionData.externalUrl.trim()}`;
    }

    // SIEMPRE forzar estado 'Pendiente de revisión' (nunca público ni verificado)
    const payload = {
      titulo: (contributionData.title || '').trim(),
      materia: materiaValue,
      categoria: 'Aporte Estudiantil',
      url: finalUrl,
      autor: (contributionData.author || '').trim(),
      descripcion: descriptionText,
      fuente: sourceLabel,
      fecha_publicacion: fechaPublicacion,
      tamano: sizeLabel,
      estado: 'Pendiente de revisión'
    };

    const { error } = await supabase
      .from(TABLE_DOCUMENTS)
      .insert([payload]);

    if (error) {
      console.error('[Aportes Alumnos] Error al registrar aporte en Supabase:', error);
      const msg = error?.message || '';
      if (/row-level security|policy|permission denied|42501/i.test(msg)) {
        throw new Error('Supabase requiere habilitar la política RLS de envío público en estado pendiente (ejecuta supabase_aportes_rls.sql en tu proyecto).');
      }
      throw new Error(`No se pudo registrar el aporte: ${msg || 'error desconocido.'}`);
    }

    return this.mapSupabaseDoc(payload);
  }

  /* ==========================================================================
     ACTUALIZAR Y ELIMINAR DOCUMENTOS EN SUPABASE
     ========================================================================== */
  async updateDocument(id, updates) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('Supabase no disponible para actualizar');
    }

    const payload = {};
    if (updates.title !== undefined) payload.titulo = updates.title;
    if (updates.subject !== undefined) payload.materia = updates.subject;
    if (updates.docType !== undefined) payload.categoria = updates.docType;
    if (updates.author !== undefined) payload.autor = updates.author;
    if (updates.description !== undefined) payload.descripcion = updates.description;
    if (updates.source !== undefined) payload.fuente = updates.source;
    if (updates.verificationStatus !== undefined) payload.estado = updates.verificationStatus;
    if (updates.downloadUrl !== undefined) payload.url = updates.downloadUrl;
    if (updates.publishYear !== undefined) {
      const cleanYear = String(updates.publishYear || '').trim().match(/^(19|20)\d{2}$/)?.[0];
      if (cleanYear) {
        payload.fecha_publicacion = `${cleanYear}-01-01`;
      }
    }

    if (Object.keys(payload).length > 0) {
      const { data, error } = await supabase
        .from(TABLE_DOCUMENTS)
        .update(payload)
        .eq('id', id)
        .select();

      if (error) {
        console.error('[Supabase DB] Error actualizando documento en Supabase:', error);
        throw error;
      }

      return data && data[0] ? this.mapSupabaseDoc(data[0]) : null;
    }

    return await this.getDocumentById(id);
  }

  async deleteDocument(id) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('Supabase no disponible para eliminar');
    }

    // Obtener URL antes de eliminar para limpiar archivo en aportes-pendientes/ si aplica
    let docToDelete = null;
    try {
      docToDelete = await this.getDocumentById(id);
    } catch {
      docToDelete = null;
    }

    const { error } = await supabase
      .from(TABLE_DOCUMENTS)
      .delete()
      .eq('id', id);

    if (error) {
      console.error('[Supabase DB] Error eliminando documento en Supabase:', error);
      throw error;
    }

    if (docToDelete?.downloadUrl) {
      await this.deletePendingStorageFileByUrl(docToDelete.downloadUrl);
    }

    return true;
  }

  /* ==========================================================================
     MATERIAS / CATEGORÍAS JURÍDICAS (EXCLUSIVAMENTE SUPABASE)
     ========================================================================== */

  /**
   * Obtiene la lista de materias EXCLUSIVAMENTE desde la tabla 'materias' de Supabase
   * ordenada por 'nombre' ascendentemente.
   * Los conteos de documentos asociados se calculan dinámicamente.
   */
  async getAllSubjects() {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      console.warn('[Supabase DB] Supabase no disponible. No se pueden cargar materias.');
      return [];
    }

    let subjects = [];
    try {
      // 1. Consultar directamente la tabla 'materias' ordenada por 'nombre'
      let { data, error } = await supabase
        .from(TABLE_SUBJECTS)
        .select('*')
        .order('nombre', { ascending: true });

      // Compatibilidad si la tabla usa la columna 'name'
      if (error && error.message && (error.message.includes('nombre') || error.message.includes('column'))) {
        const retry = await supabase
          .from(TABLE_SUBJECTS)
          .select('*')
          .order('name', { ascending: true });
        data = retry.data;
        error = retry.error;
      }

      if (error) {
        console.warn('[Supabase DB] Error consultando tabla materias en Supabase:', error.message);
        return [];
      }

      subjects = Array.isArray(data) ? data.map(row => {
        const rawNom = row.nombre || row.name || 'Sin nombre';
        const nom = this.formatMetadataLabel(rawNom, { preserveProperMixed: true });
        const id = row.id !== undefined && row.id !== null 
          ? String(row.id) 
          : (row.slug || rawNom.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '_'));
        return {
          id: id,
          name: nom,
          nombre: nom,
          rawName: rawNom,
          icon: row.icono || row.icon || 'book-open',
          desc: row.descripcion || row.desc || '',
          count: 0
        };
      }) : [];
    } catch (err) {
      console.warn('[Supabase DB] Fallo al conectar con Supabase para listar materias:', err);
      return [];
    }

    // Calcular conteo dinámico solo sobre documentos públicos (aprobados/verificados)
    const allDocs = await this.getAllDocuments();
    const publicDocs = allDocs.filter(d => this.isPublicDocument(d));
    const normalize = (str) => (str || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

    return subjects.map(sub => {
      const subIdNorm = normalize(sub.id);
      const subNameNorm = normalize(sub.rawName || sub.name || sub.nombre);

      const count = publicDocs.filter(d => {
        const docSubIdNorm = normalize(d.subjectId);
        const docSubNorm = normalize(d.rawSubject || d.subject);

        return (
          docSubIdNorm === subIdNorm ||
          docSubNorm === subNameNorm ||
          (subIdNorm && docSubNorm.includes(subIdNorm)) ||
          (subNameNorm && (docSubNorm.includes(subNameNorm) || subNameNorm.includes(docSubNorm)))
        );
      }).length;

      return { ...sub, count };
    });
  }

  /**
   * Inserta una nueva materia en Supabase en la tabla 'materias'.
   * Usa: await supabase.from('materias').insert([{ nombre: valorDelInput }]);
   */
  async addSubject(subjectData) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      const errorMsg = 'No hay conexión con Supabase. Verifica tu red.';
      console.error('Error al insertar materia:', errorMsg);
      alert('No se pudo agregar la materia: ' + errorMsg);
      return null;
    }

    const rawName = typeof subjectData === 'string' ? subjectData : (subjectData.nombre || subjectData.name || '');
    const nombreLimpio = rawName.trim();

    if (!nombreLimpio) {
      const errorMsg = 'El nombre de la materia no puede estar vacío.';
      console.error('Error al insertar materia:', errorMsg);
      alert('No se pudo agregar la materia: ' + errorMsg);
      return null;
    }

    try {
      // Inserción asíncrona en Supabase
      const { data, error } = await supabase
        .from('materias')
        .insert([{ nombre: nombreLimpio }])
        .select();

      if (error) {
        console.error('Error al insertar materia en Supabase:', error);
        alert('No se pudo agregar la materia: ' + (error.message || error.details || 'Error desconocido'));
        return null;
      }

      console.log('✅ Materia agregada con éxito en Supabase:', nombreLimpio);
      return data && data[0] ? data[0] : { nombre: nombreLimpio };
    } catch (err) {
      console.error('Excepción al insertar materia en Supabase:', err);
      alert('Error al agregar materia: ' + (err.message || err));
      return null;
    }
  }

  /**
   * Elimina una materia de la tabla 'materias' en Supabase por su ID.
   * Usa: await supabase.from('materias').delete().eq('id', materiaId);
   */
  async deleteSubject(id) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con Supabase. Verifica tu conexión a internet.');
    }

    try {
      const { error } = await supabase
        .from('materias')
        .delete()
        .eq('id', id);

      if (error) {
        console.error('[Supabase DB] Error al eliminar materia en Supabase:', error);
        throw new Error(error.message || error.details || 'No se pudo eliminar la materia de Supabase.');
      }

      console.log(`✅ Materia con ID "${id}" eliminada exitosamente de Supabase.`);
      return true;
    } catch (err) {
      console.error('[Supabase DB] Excepción al eliminar materia:', err);
      throw err;
    }
  }

  /* ==========================================================================
     UBICACIONES DE TRIBUNALES (EXCLUSIVAMENTE SUPABASE - TABLA 'tribunales')
     ========================================================================== */

  /**
   * Extrae la URL limpia del atributo src="..." si el valor contiene un <iframe> completo.
   * Si ya es una URL limpia, la devuelve tal cual (recortada).
   */
  extractCleanEmbedUrl(rawInput) {
    if (typeof rawInput !== 'string') return '';
    let value = rawInput.trim();
    if (!value) return '';

    // Solo extraer src="..." si no es ya una URL HTTP/HTTPS limpia
    const isPlainHttpUrl = /^['"]?https?:\/\/[^\s<>'"]+['"]?$/i.test(value);
    if (!isPlainHttpUrl && (/<iframe\b/i.test(value) || /\bsrc\s*=/i.test(value))) {
      const match = value.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
      if (match) {
        value = (match[1] || match[2] || match[3] || '').trim();
      }
    }

    // Quitar comillas accidentales alrededor de la URL y decodificar &amp;
    value = value.replace(/^['"]+|['"]+$/g, '').replace(/&amp;/gi, '&').trim();
    return value;
  }

  /**
   * Normaliza una clasificación oficial de la sección Tribunales:
   * únicamente 'Juzgados', 'Tribunales' o 'Dependencias'.
   */
  normalizeTribunalCategoria(rawValue) {
    const norm = String(rawValue || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

    if (!norm) return '';
    if (norm === 'juzgados' || norm === 'juzgado') return 'Juzgados';
    if (norm === 'tribunales' || norm === 'tribunal') return 'Tribunales';
    if (norm === 'dependencias' || norm === 'dependencia') return 'Dependencias';
    return '';
  }

  /**
   * Infere una clasificación por defecto según el nombre del registro
   * cuando un registro existente aún no tiene clasificación explícita.
   */
  inferTribunalCategoriaFromName(nombre) {
    const norm = String(nombre || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

    if (/^juzgados?\b/.test(norm)) return 'Juzgados';
    if (/^(tribunales?|tribunal|salas?)\b/.test(norm)) return 'Tribunales';
    if (/^(fiscalias?|defensorias?|procuradurias?|ministerio publico|dependencias?)\b/.test(norm)) {
      return 'Dependencias';
    }
    if (/\bjuzgados?\b/.test(norm)) return 'Juzgados';
    if (/\btribunales?\b|\btribunal\b|\bsalas?\b|\bpleno\b|\bsuprema corte\b|\bcolegiados?\b/.test(norm)) {
      return 'Tribunales';
    }
    return 'Dependencias';
  }

  /**
   * Resuelve la clasificación de un registro de 'tribunales' sin modificar ni depender
   * del catálogo de materias académicas.
   */
  resolveTribunalCategoria(row) {
    const explicit =
      this.normalizeTribunalCategoria(row?.categoria) ||
      this.normalizeTribunalCategoria(row?.tipo) ||
      this.normalizeTribunalCategoria(row?.clasificacion) ||
      this.normalizeTribunalCategoria(row?.materia);

    if (explicit) {
      return { categoria: explicit, isInferred: false };
    }

    return {
      categoria: this.inferTribunalCategoriaFromName(row?.nombre || ''),
      isInferred: true
    };
  }

  mapSupabaseTribunal(row) {
    const { categoria, isInferred } = this.resolveTribunalCategoria(row);
    return {
      id: row.id,
      nombre: row.nombre || '',
      categoria,
      isCategoriaInferred: isInferred,
      materia: row.materia || '',
      direccion: row.direccion || '',
      maps_url: row.maps_url || '',
      embed_url: this.extractCleanEmbedUrl(row.embed_url || ''),
      created_at: row.created_at || null
    };
  }

  /**
   * Obtiene todos los registros de la tabla 'tribunales' en Supabase sin omitir campos existentes.
   */
  async getAllTribunales() {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con el cliente de Supabase.');
    }

    const { data, error } = await supabase
      .from(TABLE_TRIBUNALES)
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      console.error('[Supabase DB] Error consultando tabla tribunales:', error);
      throw new Error(error.message || 'No se pudieron cargar las ubicaciones de tribunales.');
    }

    if (Array.isArray(data) && data.some(r => r && Object.prototype.hasOwnProperty.call(r, 'categoria'))) {
      this.tribunalesHasCategoriaColumn = true;
    }

    return Array.isArray(data) ? data.map(row => this.mapSupabaseTribunal(row)) : [];
  }

  /**
   * Crea un nuevo registro en la tabla 'tribunales' de Supabase (solo admins con sesión).
   */
  async addTribunal(tribunalData) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con Supabase.');
    }

    const categoria =
      this.normalizeTribunalCategoria(tribunalData.categoria || tribunalData.materia) ||
      this.inferTribunalCategoriaFromName(tribunalData.nombre || '');

    const payload = {
      nombre: (tribunalData.nombre || '').trim(),
      materia: this.tribunalesHasCategoriaColumn && tribunalData.materia
        ? String(tribunalData.materia).trim()
        : categoria,
      direccion: (tribunalData.direccion || '').trim(),
      maps_url: (tribunalData.maps_url || '').trim(),
      embed_url: this.extractCleanEmbedUrl(tribunalData.embed_url || '')
    };

    if (this.tribunalesHasCategoriaColumn) {
      payload.categoria = categoria;
    }

    const { data, error } = await supabase
      .from(TABLE_TRIBUNALES)
      .insert([payload])
      .select();

    if (error) {
      console.error('[Supabase DB] Error al insertar tribunal:', error);
      throw new Error(error.message || 'No se pudo guardar el tribunal en Supabase.');
    }

    return data && data[0] ? this.mapSupabaseTribunal(data[0]) : this.mapSupabaseTribunal(payload);
  }

  /**
   * Actualiza un registro existente en la tabla 'tribunales' de Supabase.
   */
  async updateTribunal(id, updates) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con Supabase.');
    }

    const payload = {};
    if (updates.nombre !== undefined) payload.nombre = String(updates.nombre).trim();
    if (updates.direccion !== undefined) payload.direccion = String(updates.direccion).trim();
    if (updates.maps_url !== undefined) payload.maps_url = String(updates.maps_url).trim();
    if (updates.embed_url !== undefined) payload.embed_url = this.extractCleanEmbedUrl(updates.embed_url);

    if (updates.categoria !== undefined) {
      const normalizedCat =
        this.normalizeTribunalCategoria(updates.categoria) ||
        this.inferTribunalCategoriaFromName(updates.nombre || '');
      if (this.tribunalesHasCategoriaColumn) {
        payload.categoria = normalizedCat;
        if (updates.materia !== undefined) {
          payload.materia = String(updates.materia).trim();
        }
      } else {
        payload.materia = normalizedCat;
      }
    } else if (updates.materia !== undefined) {
      payload.materia = String(updates.materia).trim();
    }

    const { data, error } = await supabase
      .from(TABLE_TRIBUNALES)
      .update(payload)
      .eq('id', id)
      .select();

    if (error) {
      console.error('[Supabase DB] Error actualizando tribunal:', error);
      throw new Error(error.message || 'No se pudo actualizar el tribunal en Supabase.');
    }

    return data && data[0] ? this.mapSupabaseTribunal(data[0]) : null;
  }

  /**
   * Elimina un registro de la tabla 'tribunales' de Supabase por su ID.
   */
  async deleteTribunal(id) {
    await this.initPromise;
    const supabase = getSupabase();

    if (!supabase) {
      throw new Error('No hay conexión con Supabase.');
    }

    const { error } = await supabase
      .from(TABLE_TRIBUNALES)
      .delete()
      .eq('id', id);

    if (error) {
      console.error('[Supabase DB] Error eliminando tribunal:', error);
      throw new Error(error.message || 'No se pudo eliminar el tribunal de Supabase.');
    }

    return true;
  }

  /* ==========================================================================
     SUPABASE REALTIME: ESCUCHA DE CAMBIOS EN VIVO ('schema-db-changes')
     ========================================================================== */

  /**
   * Activa Supabase Realtime usando supabase.channel('schema-db-changes')
   * para escuchar los eventos 'INSERT', 'UPDATE' y 'DELETE' en las tablas
   * 'documentos' y 'materias'.
   * @param {Function} onRealtimeChange Callback que se ejecuta ante cualquier cambio
   * @returns {RealtimeChannel|null}
   */
  subscribeToRealtime(onRealtimeChange) {
    const supabase = getSupabase();
    if (!supabase) {
      console.warn('[Realtime] Supabase no disponible para canal Realtime.');
      return null;
    }

    // Si ya existe un canal previo, limpiarlo para evitar oyentes duplicados
    if (this.realtimeChannel) {
      try {
        supabase.removeChannel(this.realtimeChannel);
      } catch (e) {
        console.warn('[Realtime] Error al remover canal previo:', e);
      }
    }

    const channel = supabase.channel('schema-db-changes')
      .on(
        'postgres_changes',
        {
          event: '*', // Escucha INSERT, UPDATE, DELETE
          schema: 'public',
          table: TABLE_DOCUMENTS // 'documentos'
        },
        (payload) => {
          console.log(`📡 [Realtime] Cambio detectado en tabla '${TABLE_DOCUMENTS}': ${payload.eventType}`, payload);
          if (typeof onRealtimeChange === 'function') {
            onRealtimeChange({ table: TABLE_DOCUMENTS, eventType: payload.eventType, payload });
          }
          window.dispatchEvent(new CustomEvent('databaseChanged', {
            detail: { table: TABLE_DOCUMENTS, eventType: payload.eventType, payload }
          }));
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*', // Escucha INSERT, UPDATE, DELETE
          schema: 'public',
          table: TABLE_SUBJECTS // 'materias'
        },
        (payload) => {
          console.log(`📡 [Realtime] Cambio detectado en tabla '${TABLE_SUBJECTS}': ${payload.eventType}`, payload);
          if (typeof onRealtimeChange === 'function') {
            onRealtimeChange({ table: TABLE_SUBJECTS, eventType: payload.eventType, payload });
          }
          window.dispatchEvent(new CustomEvent('databaseChanged', {
            detail: { table: TABLE_SUBJECTS, eventType: payload.eventType, payload }
          }));
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*', // Escucha INSERT, UPDATE, DELETE
          schema: 'public',
          table: TABLE_TRIBUNALES // 'tribunales'
        },
        (payload) => {
          console.log(`📡 [Realtime] Cambio detectado en tabla '${TABLE_TRIBUNALES}': ${payload.eventType}`, payload);
          if (typeof onRealtimeChange === 'function') {
            onRealtimeChange({ table: TABLE_TRIBUNALES, eventType: payload.eventType, payload });
          }
          window.dispatchEvent(new CustomEvent('databaseChanged', {
            detail: { table: TABLE_TRIBUNALES, eventType: payload.eventType, payload }
          }));
        }
      )
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          console.log('🟢 [Supabase Realtime] Canal "schema-db-changes" conectado y activo. Sincronización en vivo habilitada para "documentos", "materias" y "tribunales".');
        } else if (status === 'CHANNEL_ERROR') {
          console.warn('⚠️ [Supabase Realtime] Error en canal "schema-db-changes":', err);
        } else if (status === 'TIMED_OUT') {
          console.warn('⏱️ [Supabase Realtime] Tiempo de espera agotado al conectar canal.');
        } else if (status === 'CLOSED') {
          console.log('⚪ [Supabase Realtime] Canal cerrado.');
        }
      });

    this.realtimeChannel = channel;
    return channel;
  }

  /* ==========================================================================
     ESTADÍSTICAS Y UTILIDADES
     ========================================================================== */
  async getStats() {
    const docs = await this.getAllDocuments();
    const subjects = await this.getAllSubjects();
    const publicDocs = docs.filter(d => this.isPublicDocument(d));
    const activeSubjectsCount = this.countActiveSubjects(subjects, publicDocs);
    return {
      totalDocs: docs.length,
      publicDocs: publicDocs.length,
      verifiedDocs: publicDocs.filter(d => this.isVerifiedDocument(d)).length,
      approvedDocs: publicDocs.filter(d => !this.isVerifiedDocument(d)).length,
      pendingDocs: docs.filter(d => this.isPendingDocument(d)).length,
      rejectedDocs: docs.filter(d => this.isRejectedDocument(d)).length,
      totalSubjects: activeSubjectsCount,
      studentUploads: publicDocs.filter(d => d.docType.includes('Estudiante') || d.studentSubmitter || d.isSupabase).length
    };
  }

  async exportDatabaseJSON() {
    const docs = await this.getAllDocuments();
    const subjects = await this.getAllSubjects();
    return JSON.stringify({
      exportDate: new Date().toISOString(),
      version: '2.0-supabase',
      subjects,
      documents: docs
    }, null, 2);
  }

  async importDatabaseJSON(jsonString) {
    const data = JSON.parse(jsonString);
    const supabase = getSupabase();
    if (!supabase) throw new Error('Supabase no disponible');

    if (Array.isArray(data.subjects)) {
      for (const sub of data.subjects) {
        await this.addSubject(sub);
      }
    }
    if (Array.isArray(data.documents)) {
      for (const doc of data.documents) {
        await this.addDocument(doc);
      }
    }
    return true;
  }

  formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }
}

export const db = new LegalDatabase();

