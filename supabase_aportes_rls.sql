-- =============================================================================
-- POLÍTICAS DE SEGURIDAD (RLS + STORAGE): Aportes Moderados de Alumnos
-- Biblioteca Jurídica Universitaria ICEP
--
-- PROPÓSITO:
--   1. Permitir a visitantes/alumnos (rol `anon`) enviar aportes académicos
--      ÚNICAMENTE en estado 'Pendiente de revisión' (nunca autopublicados).
--   2. Impedir que visitantes (rol `anon`) lean documentos pendientes/rechazados,
--      modifiquen (UPDATE) o eliminen (DELETE) registros aprobados o existentes.
--   3. Restringir las subidas públicas de archivos en Supabase Storage al bucket
--      'documentos-pdf' dentro de la carpeta 'aportes-pendientes/' y solo .pdf.
--   4. Dar control total (revisar, asignar materia, aprobar/verificar, rechazar
--      y eliminar) únicamente a administradores autenticados (Supabase Auth).
--
-- INSTRUCCIONES:
--   1. Ir a https://supabase.com -> tu proyecto -> SQL Editor
--   2. Revisar y ejecutar este script completo (es idempotente y NO borra datos).
-- =============================================================================

-- 1. Asegurar columnas opcionales sin alterar ni eliminar datos existentes
ALTER TABLE public.documentos
  ADD COLUMN IF NOT EXISTS fecha_publicacion TEXT,
  ADD COLUMN IF NOT EXISTS tamano TEXT;

-- 2. Habilitar Row Level Security en public.documentos
ALTER TABLE public.documentos ENABLE ROW LEVEL SECURITY;

-- NOTA IMPORTANTE DE SEGURIDAD:
-- En PostgreSQL, las políticas RLS permisivas se combinan con OR. Si en tu tabla
-- `public.documentos` existía previamente una política amplia (ej. "Enable read access
-- for all users" con USING (true) o "Permitir todo"), revisa el resultado de la consulta
-- final y elimina cualquier política antigua que permita lectura sin filtro de estado o
-- escritura libre para el rol `anon`.

-- 3. Limpiar únicamente las políticas previas de este flujo si se re-ejecuta
DROP POLICY IF EXISTS "Lectura publica solo aprobados y verificados" ON public.documentos;
DROP POLICY IF EXISTS "Lectura completa para administradores" ON public.documentos;
DROP POLICY IF EXISTS "Envio publico solo pendiente de revision" ON public.documentos;
DROP POLICY IF EXISTS "Gestion completa para administradores" ON public.documentos;

-- 3a. SELECT público (anon): SOLO documentos aprobados o verificados
CREATE POLICY "Lectura publica solo aprobados y verificados"
  ON public.documentos
  FOR SELECT
  TO anon
  USING (
    estado IN ('Material verificado', 'Verificado', 'Aprobado')
  );

-- 3b. SELECT autenticado (admins): ver TODOS los documentos (incluidos pendientes y rechazados)
CREATE POLICY "Lectura completa para administradores"
  ON public.documentos
  FOR SELECT
  TO authenticated
  USING (auth.role() = 'authenticated');

-- 3c. INSERT público (anon): SOLO permitido si el estado es 'Pendiente de revisión'
--     y contiene título, autor y URL/enlace no vacíos.
--     Bloquea cualquier intento de autopublicarse como 'Material verificado' o 'Aprobado'.
CREATE POLICY "Envio publico solo pendiente de revision"
  ON public.documentos
  FOR INSERT
  TO anon
  WITH CHECK (
    estado = 'Pendiente de revisión'
    AND titulo IS NOT NULL AND length(trim(titulo)) > 0
    AND autor IS NOT NULL AND length(trim(autor)) > 0
    AND url IS NOT NULL AND length(trim(url)) > 0
  );

-- 3d. INSERT / UPDATE / DELETE para administradores autenticados (Supabase Auth)
--     Nota: el rol `anon` NO tiene ninguna política de UPDATE ni DELETE,
--     por lo que no puede alterar ni borrar registros existentes ni aprobados.
CREATE POLICY "Gestion completa para administradores"
  ON public.documentos
  FOR ALL
  TO authenticated
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- =============================================================================
-- 4. POLÍTICAS DE SUPABASE STORAGE (Bucket 'documentos-pdf')
-- =============================================================================

DROP POLICY IF EXISTS "Lectura publica PDFs bucket documentos-pdf" ON storage.objects;
DROP POLICY IF EXISTS "Subida publica solo PDF en aportes-pendientes" ON storage.objects;
DROP POLICY IF EXISTS "Gestion completa Storage para administradores" ON storage.objects;

-- 4a. Lectura pública de PDFs alojados en el bucket 'documentos-pdf'
CREATE POLICY "Lectura publica PDFs bucket documentos-pdf"
  ON storage.objects
  FOR SELECT
  TO public
  USING (bucket_id = 'documentos-pdf');

-- 4b. Subida pública (anon): SOLO archivos .pdf dentro de la carpeta 'aportes-pendientes/'
--     No permite sobrescribir ni borrar archivos aprobados en la raíz del bucket.
CREATE POLICY "Subida publica solo PDF en aportes-pendientes"
  ON storage.objects
  FOR INSERT
  TO anon
  WITH CHECK (
    bucket_id = 'documentos-pdf'
    AND lower(name) LIKE 'aportes-pendientes/%.pdf'
  );

-- 4c. Administradores autenticados: subir, actualizar y eliminar cualquier PDF del bucket
CREATE POLICY "Gestion completa Storage para administradores"
  ON storage.objects
  FOR ALL
  TO authenticated
  USING (bucket_id = 'documentos-pdf' AND auth.role() = 'authenticated')
  WITH CHECK (bucket_id = 'documentos-pdf' AND auth.role() = 'authenticated');

-- =============================================================================
-- 5. VERIFICACIÓN DE POLÍTICAS ACTIVAS
-- =============================================================================
SELECT schemaname, tablename, policyname, roles, cmd
FROM pg_policies
WHERE (schemaname = 'public' AND tablename = 'documentos')
   OR (schemaname = 'storage' AND tablename = 'objects')
ORDER BY tablename, policyname;
