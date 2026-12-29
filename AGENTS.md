<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

---

## Orquestación de agentes (obligatoria en cada sesión)

Decisión del usuario (2026-11-19). Se aplica siempre en este proyecto, sin que haga falta pedirlo:

- **Opus (sesión principal)** orquesta: planifica, decide arquitectura, resuelve errores complejos, despliega y commitea. No delega esas decisiones.
- **`explorer`** (`.claude/agents/explorer.md`, Haiku, esfuerzo medio): toda investigación de código de solo lectura. Lanzarlo antes de planificar.
- **`escritor`** (`.claude/agents/escritor.md`, Sonnet): toda implementación de un plan ya aprobado (código + tests + typecheck). No despliega ni hace push.
- Flujo: explorer → plan de Opus (mostrar al usuario si es grande) → escritor → revisión y verificación de Opus → deploy/commit.

## Aprendizaje de errores (engram)

El hook `PostToolUseFailure` (`.claude/hooks/engram-errores.mjs`) registra cada error en engram (proyecto `deli-gastro-`) y trae errores parecidos ya vistos. Al resolver un error, guardar causa raíz + solución con `mem_save` (type `bugfix`, título con la etiqueta `[hash]` del error). Antes de depurar, mirar lo que trajo el hook.

## Roles de usuarios del admin (decisión 2026-11-19)

- Roles predeterminados con permisos prearmados por sección (ninguno / ver / editar): **admin**, **gerente de tienda**, **cajero**, **repartidor**.
- **Solo el admin** crea usuarios y edita los permisos de cada usuario por separado.
- **Repartidor**: una única función (la app de repartos que ya tiene); sus permisos no se editan.

---

# Skills disponibles en este proyecto

Todas las skills están en `./Skills/`. Leer el SKILL.md correspondiente antes de usarlas.

## Diseño UI/UX — Stitch Kit

| Skill | Carpeta | Uso |
|---|---|---|
| **stitch-orchestrator** | `Skills/stitch-orchestrator` | Flujo completo stitch: ideación → spec → componentes → a11y |
| **stitch-nextjs-components** | `Skills/stitch-nextjs-components` | Convierte diseños en componentes Next.js 15 App Router (Server/Client split, TypeScript strict) |
| **stitch-design-system** | `Skills/stitch-design-system` | Aplica consistencia visual al sistema neumórfico existente |
| **stitch-a11y** | `Skills/stitch-a11y` | Validación WCAG AA/AAA — contraste, aria, teclado |
| **stitch-animate** | `Skills/stitch-animate` | Agrega animaciones consistentes (Tailwind keyframes, Framer Motion) |
| **stitch-shadcn-ui** | `Skills/stitch-shadcn-ui` | Genera componentes al estilo shadcn/ui adaptables al neumorfismo |
| **stitch-react-components** | `Skills/stitch-react-components` | Componentes React puros con TypeScript strict |
| **stitch-html-components** | `Skills/stitch-html-components` | Componentes HTML5 semánticos |
| **stitch-ideate** | `Skills/stitch-ideate` | Analiza tendencias, propone 3 direcciones de diseño |
| **stitch-ued-guide** | `Skills/stitch-ued-guide` | Guía de experiencia de usuario |
| **stitch-ui-design-spec-generator** | `Skills/stitch-ui-design-spec-generator` | Genera specs de diseño detalladas |
| **stitch-ui-design-variants** | `Skills/stitch-ui-design-variants` | Genera variantes UI de un componente |
| **stitch-ui-prompt-architect** | `Skills/stitch-ui-prompt-architect` | Ingeniería de prompts para generación de UI |
| **stitch-design-md** | `Skills/stitch-design-md` | Crea y gestiona DESIGN.md del proyecto |
| **stitch-loop** | `Skills/stitch-loop` | Ciclo iterativo de refinamiento de diseño |

## Diseño UI/UX — Complementarios

| Skill | Carpeta | Uso |
|---|---|---|
| **ui-ux-pro-max** | `Skills/ui-ux-pro-max` | Jerarquía visual, spacing, estados interactivos, audit completo UX |
| **magicui** | `Skills/magicui` | Componentes animados de Magic UI para enriquecer el sistema |
| **the-architect** | `Skills/the-architect` | Decisiones de arquitectura técnica y de componentes |

## Workflow y ejecución

| Skill | Carpeta | Uso |
|---|---|---|
| **stitch-orchestrator** | `Skills/stitch-orchestrator` | Coordina el flujo completo de diseño → código |
| **writing-plans** | `Skills/writing-plans` | Crea planes de implementación estructurados |
| **executing-plans** | `Skills/executing-plans` | Ejecuta planes con checkpoints y control de estado |
| **verification-before-completion** | `Skills/verification-before-completion` | Verifica que el trabajo cumpla lo especificado antes de cerrar |
| **subagent-driven-development** | `Skills/subagent-driven-development` | Descompone tareas y las delega a subagentes paralelos |
| **systematic-debugging** | `Skills/systematic-debugging` | Debugging metódico para UI/lógica |
| **using-superpowers** | `Skills/using-superpowers` | Guía de uso de todas las capacidades de agente |

---

## Cloudflare: cuenta única del proyecto

**Todo va en la cuenta Opsyn-La gambeta Dely**: ID `e7351dd776e005da826ba6f2a5aae4c1`, subdominio `opsyn-la-gambeta-dely.workers.dev`, zona `la-gambeta.com`.

- NUNCA desplegar, crear recursos ni loguearse en otra cuenta (Opsyn wallet, Proyectos OPSYN, Opsyn Dely). Si algo vive en otra cuenta, se migra a esta.
- Ninguna URL, secreto o webhook nuevo apunta a `opsyn-dely.workers.dev` ni a `frankie-400.workers.dev`.
- Antes de desplegar, confirmar que el `account_id` del wrangler sea el de arriba. App: `bash scripts/cf-deploy.sh`.
- Workers de esta cuenta: `opsyn-dely` (`opsyndely.la-gambeta.com`), `whatsapp-bot`, `fudo-gateway`, `uploads`, `pedidos-webhook`, `finanzas-sync`, `encuestas-cron`. Bucket R2: `deli-gastro-productos`.
- Para desplegar un Worker de `workers/`: `wrangler deploy --config <ruta absoluta>/wrangler.toml` y `secret put --name <worker>`, comprobando el nombre en `Uploaded <worker>`. Sin esto wrangler usa la config de la app y pisa `opsyn-dely`.
- `dely-proxy` se borró del repo (el webhook de Meta apunta directo a `whatsapp-bot`); falta eliminar el Worker y el dominio `bot-dely.opsyn.app` de Cloudflare.

---

## Contexto del Design System Deli-Gastro

**Stack:** Next.js 16.2.4 App Router · TypeScript · Tailwind CSS v4 · Cloudflare D1 + Better Auth · React-Leaflet

**Tokens de color (globals.css):**
- El admin, el portal del cliente, el repartidor y el ingreso usan la identidad La Gambeta (`data-portal="gambeta"`, `src/styles/gambeta.css`). El panel, denso, suma `.gb-panel` (`src/styles/gambeta-panel.css`). Las páginas fuera de ese contenedor siguen con el violeta Opsyn de `tokens.css`.
- Marca: bordó (`--color-brand-orange`, nombre heredado; no es naranja). Como texto usar `--app-accent-text`.
- El copyright «Opsyn Dely · Opsyn Soluciones» no se quita: lo exige la verificación de Meta.
- Fondos con la marca (`--app-bg` / `--app-surface` / `--app-inset`): claro crema `#f0dfc5` / `#faf3e6` / `#eadbc0`; oscuro tinta `#171411` / `#241e19` / `#120f0d`.
- Bordes: `--app-border` es decorativo (tarjetas); los controles (inputs, switch, botón secundario) usan `--app-control-border` (>= 3:1) o la clase `.control-border`.
- Tamaños de texto: `text-2xs` (11 px, el mínimo; no usar `text-[Npx]` con N < 12 ni `transition-all`; lo vigila `tests/ui-tokens.test.ts`). `text-xs` son 12 px reales.
- Colores de trazos de Leaflet: `BRAND_STROKE` en `src/lib/brandColors.ts`; en HTML/CSS inline, `var(--color-brand-orange)`.

**Clases utilitarias existentes:**
`.neumorphic` `.neumorphic-inset` `.neumorphic-hover` `.btn-glow` `.badge-green` `.badge-red` `.badge-blue` `.badge-yellow` `.badge-orange` `.glass-effect` `.card-hover-lift` `.page-fade` `.fade-up-1..4`

**Fuentes:** con la marca, Oswald (títulos, botones) + Lora (cuerpo), en `src/components/portal/fonts.ts`; fuera de ella, Manrope + Inter (`layout.tsx`)

**Reglas absolutas:**
1. Tema claro/oscuro global, **oscuro por defecto** (`<html data-theme>`, `src/lib/theme/`). Sin clases `dark:`: los colores salen de los tokens `--app-*` de `globals.css`; los neutros de Tailwind se remapean ahí. Colores nuevos → token, no hex fijo.
2. NUNCA emojis como íconos estructurales → usar Lucide React
3. SIEMPRE `aria-label` en botones icon-only
4. NUNCA `<button>` anidado dentro de `<Link>`
5. Sin Material Symbols (eliminar `<link>` de `layout.tsx:31`)

**Portales:**
- Admin: `/src/app/admin/` — sidebar fijo, Kanban, mapa Leaflet, productos, puntos, configuración
- Cliente: `/src/app/cliente/` — `max-w-2xl mx-auto`, bottom-nav, chat IA, reseñas, fidelidad

**Fase 1 activa — componentes a crear en `src/components/ui/`:**
`Button` · `Modal` (con focus trap) · `Field` (label+input+error) · `Switch` · `Badge` · `Card` · `PageContainer` · `src/lib/cn.ts` · `src/lib/useFocusTrap.ts`
