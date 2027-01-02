-- 20270102000000_historico_correcciones.sql
-- Cada correccion a la historia transcrita (la app de 2025 y el cuaderno) guarda el renglon ENTERO como estaba,
-- para poder deshacerla. Diseno: cambios/2027-01-02-corregir-la-historia.md
--
-- SIN DATOS: el repo es publico. Las correcciones las aplica historico/corregir.py.
create table if not exists historico.correcciones (
  id bigint generated always as identity primary key,
  tabla text not null check (tabla in ('app_ordenes', 'app_lineas', 'app_pagos', 'hechos')),
  clave text not null,
  antes jsonb not null,           -- el renglon completo, como se cargo
  despues jsonb,                  -- solo lo que cambio; null = el renglon se quito
  motivo text not null,
  en timestamptz not null default now(),
  unique (tabla, clave)
);
alter table historico.correcciones enable row level security;
-- Por nombre de rol: «from public» no cierra lo que Supabase concede solo (regla 42).
revoke all on historico.correcciones from public, anon, authenticated;
grant select, insert, update, delete on historico.correcciones to service_role;
