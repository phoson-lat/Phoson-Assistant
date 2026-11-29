# Phoson Assistant — Arquitectura de agentes persistentes y proactivos

**Propuesta de arquitectura técnica**  
Versión: 0.1.0  
Estado: Propuesta inicial  
Fecha: 28 de noviembre de 2026

---

## 1. Resumen ejecutivo

Phoson Assistant propone una infraestructura para la creación, ejecución y coordinación de agentes de inteligencia artificial persistentes, autónomos y proactivos.

A diferencia de los asistentes conversacionales tradicionales, cuyo funcionamiento depende de una solicitud explícita del usuario, los agentes de Phoson Assistant podrán mantener objetivos a largo plazo, observar eventos, identificar oportunidades, ejecutar tareas y colaborar entre sí, incluso cuando el usuario no esté interactuando directamente con ellos.

La propuesta está inspirada en el paradigma de agentes Always-on de productos como OpenAI Dots y Grok Bot, pero busca construir una alternativa modular, extensible y self-hosted. El despliegue inicial previsto es una máquina Linux de un usuario administrador, normalmente un VPS, con Docker Compose; no se plantea inicialmente como servicio multiusuario gestionado.

El sistema estará compuesto por tres elementos principales:

- **Phoson Assistant:** infraestructura de persistencia, coordinación y proactividad.
- **Phoson Engine:** motor de razonamiento, planificación y ejecución de agentes.
- **Kriterion:** sistema de decisión encargado de determinar cuándo y cómo debe actuar un agente.

La arquitectura estará orientada a eventos, evitando la necesidad de mantener modelos de lenguaje ejecutándose continuamente.

## 2. Visión del producto

La visión de Phoson Assistant es transformar los agentes de inteligencia artificial de herramientas bajo demanda en entidades digitales persistentes capaces de colaborar continuamente con los usuarios.

Un agente deberá ser capaz de:

- Mantener una identidad, un rol y objetivos propios.
- Conservar memoria entre diferentes sesiones.
- Observar fuentes de información autorizadas.
- Identificar eventos relevantes.
- Tomar decisiones de manera autónoma.
- Planificar y ejecutar tareas complejas.
- Interactuar con aplicaciones y servicios externos.
- Colaborar con otros agentes.
- Solicitar intervención humana cuando sea necesario.
- Aprender de las interacciones y resultados anteriores.
- Mantener actividades en segundo plano.
- Comunicarse mediante diferentes dispositivos y canales.

La finalidad no es únicamente construir un asistente personal, sino una infraestructura que permita crear equipos completos de agentes digitales.

## 3. Cambio de paradigma

### 3.1. Agentes tradicionales

El funcionamiento de un agente convencional sigue un modelo reactivo:

```mermaid
flowchart LR
    U[Usuario] --> M[Mensaje]
    M --> A[Agente]
    A --> T[Herramientas]
    T --> A
    A --> R[Respuesta]
```

El agente permanece inactivo hasta que recibe una instrucción. Una vez finalizada la tarea, termina su ciclo de ejecución.

### 3.2. Agentes persistentes

En Phoson Assistant, el agente conserva su identidad, objetivos y estado independientemente de una conversación específica.

```mermaid
flowchart TD
    U[Usuario] --> E[Event Manager]
    S[Scheduler] --> E
    W[Webhooks] --> E
    A[Aplicaciones externas] --> E
    O[Otros agentes] --> E

    E --> D[Decision Engine]
    D --> P[Agente persistente]

    P <--> M[Memoria]
    P <--> G[Objetivos]
    P --> X[Execution Engine]
    X --> R[Resultados]
    R --> M
    R --> E
    R --> N[Notificaciones]
```

El usuario deja de ser la única fuente de activación del agente.

## 4. Principios de diseño

| Principio | Descripción |
|---|---|
| Persistencia | Los agentes conservan su estado independientemente de las sesiones. |
| Proactividad | Los agentes pueden identificar necesidades sin una instrucción explícita. |
| Event-driven | La ejecución se activa mediante eventos internos y externos. |
| Modularidad | Los componentes pueden evolucionar de manera independiente. |
| Model-agnostic | Integración de modelos mediante Phoson LLM, priorizando los modelos compatibles con tool calling y structured output; se contemplan capacidades de imagen cuando el modelo las ofrezca. |
| Self-hosted | Posibilidad de ejecutar la infraestructura en servidores propios. |
| Human-in-the-loop | Las acciones sensibles requieren autorización humana. |
| Multi-agent | Los agentes pueden comunicarse, delegar y colaborar. |
| Observabilidad | Las decisiones y acciones deben ser auditables. |
| Eficiencia | Evitar inferencias innecesarias y reducir el costo computacional. |
| Privacy-first | Acceso limitado a información y recursos autorizados. |

## 5. Arquitectura general

El primer canal de interacción será Telegram, utilizable desde móvil y escritorio. Las aplicaciones móvil y de escritorio propias quedan como posibles etapas posteriores; no son requisito del despliegue inicial. La interfaz web se ejecutará en un contenedor separado del servidor.

Para el despliegue de una sola máquina se prevé Docker Compose en Linux. Solo se expondrá públicamente el puerto 443, con TLS gestionado mediante desafío TLS-ALPN-01; esta opción queda sujeta a validación en el entorno real. Los demás servicios permanecerán internos a la máquina/red de Compose.

```mermaid
flowchart TD
    subgraph Clients[Interfaces de usuario]
        Telegram[Telegram: móvil / escritorio]
        Web[Phoson Web: contenedor separado]
        Future[Aplicaciones propias: posteriores]
    end

    Clients --> API[Phoson Server / API Gateway]

    subgraph Assistant[Phoson Assistant]
        Registry[Agent Registry]
        Events[Event Manager]
        Scheduler[Scheduler]
        Decision[Decision Engine]
        Goals[Goal Manager]
        Memory[Memory Manager]
        Policy[Policy Engine]
        Tasks[Task Manager]
        Communication[Agent Communication]
    end

    API <--> Assistant

    Events --> Decision
    Scheduler --> Events
    Decision --> Tasks
    Goals <--> Decision
    Memory <--> Decision
    Tasks --> Policy
    Policy --> Runtime

    subgraph Runtime[Phoson Engine]
        Loop[Agent Loop]
        LLM[Phoson LLM]
        Tools[Tool Registry / MCP]
        Middleware[Middlewares]
        Subagents[Subagents]
    end

    subgraph Execution[Execution Environment]
        Docker[Docker Workers]
        Cloud[Cloud Computers]
        Local[Local Computers]
        Browser[Browser Runtime]
        Connectors[External APIs]
    end

    Runtime <--> Execution

    subgraph Storage[Persistence Layer]
        PG[(PostgreSQL)]
        Vector[(Vector Store)]
        Redis[(Redis)]
        Objects[(Object Storage)]
    end

    Assistant <--> Storage
    Runtime <--> Storage
    Execution --> Events
```

La arquitectura se divide en cinco capas:

1. Interfaces de usuario.
2. Servidor central y API Gateway.
3. Infraestructura de agentes persistentes.
4. Motor de razonamiento y ejecución.
5. Infraestructura computacional y almacenamiento.

## 6. Componentes principales

### 6.1. Phoson Server

Phoson Server será el punto central de comunicación entre los clientes, agentes y servicios de la plataforma.

Responsabilidades:

- Autenticación y autorización.
- Administración de usuarios y organizaciones.
- Administración de agentes y equipos.
- Gestión de sesiones.
- Exposición de APIs.
- Streaming de respuestas mediante SSE o WebSockets.
- Distribución de eventos.
- Sincronización entre dispositivos.
- Gestión de notificaciones.

Los clientes no necesitarán ejecutar localmente todos los componentes del sistema. Podrán conectarse a una instancia central de Phoson Server.

### 6.2. Agent Registry

Será responsable de administrar la identidad y configuración de cada agente persistente.

Cada agente contará con:

- Identificador único.
- Nombre e identidad.
- Rol.
- Instrucciones base.
- Objetivos activos.
- Modelo de razonamiento.
- Herramientas disponibles.
- Permisos.
- Workspace.
- Memoria.
- Estado operativo.
- Configuración de proactividad.
- Presupuesto computacional.

Ejemplo de configuración:

```json
{
  "id": "agent-tech-lead",
  "name": "Atlas",
  "role": "Technical Lead",
  "status": "idle",
  "workspace": "/projects/phoson",
  "model": {
    "provider": "phoson_llm",
    "name": "configured-model"
  },
  "autonomy": {
    "enabled": true,
    "proactive": true,
    "require_approval": [
      "send_email",
      "deploy_production",
      "delete_files"
    ]
  },
  "subscriptions": [
    "github.pull_request.opened",
    "github.issue.created",
    "agent.message.received"
  ],
  "goals": [
    "Maintain software quality",
    "Coordinate development team"
  ]
}
```

### 6.3. Event Manager

El Event Manager será el componente encargado de recibir, normalizar, distribuir y administrar eventos.

Las fuentes de eventos podrán incluir:

- Mensajes del usuario.
- Correos electrónicos.
- Webhooks.
- Cambios en repositorios.
- Eventos del calendario.
- Cambios en archivos.
- Sensores y servicios locales.
- Tareas programadas.
- Resultados de otros agentes.
- Cambios en objetivos.
- Eventos generados por el propio sistema.

```mermaid
flowchart LR
    Gmail[Gmail] --> Bus[Event Bus]
    GitHub[GitHub] --> Bus
    Calendar[Calendar] --> Bus
    Local[Local Watchers] --> Bus
    Scheduler[Scheduler] --> Bus
    Agents[Agents] --> Bus

    Bus --> Router[Event Router]
    Router --> Filter[Event Filters]
    Filter --> Decision[Decision Engine]
    Decision --> Tasks[Task Queue]
```

Todos los eventos deberán seguir un esquema común.

```json
{
  "id": "evt-001",
  "type": "github.pull_request.opened",
  "source": "github",
  "timestamp": "2026-11-28T15:00:00Z",
  "tenant_id": "organization-001",
  "priority": "normal",
  "payload": {
    "repository": "phoson-engine",
    "pull_request_id": 42
  },
  "metadata": {
    "correlation_id": "workflow-001",
    "schema_version": "1.0"
  }
}
```

El sistema deberá contemplar deduplicación, reintentos, idempotencia, control de frecuencia y recuperación ante fallos. Tras una interrupción, el estado de una tarea puede permitir reanudarla, pero no siempre se podrá determinar si un efecto externo (por ejemplo, un envío o una modificación remota) llegó a producirse. En esos casos la recuperación debe reconocer el resultado como incierto y evitar repetir automáticamente una operación no idempotente sin reconciliarla o pedir intervención.

### 6.4. Scheduler

El Scheduler permitirá activar agentes y tareas en función del tiempo.

Deberá soportar:

- Ejecuciones periódicas.
- Expresiones cron.
- Ejecuciones en fechas específicas.
- Recordatorios.
- Seguimiento de tareas pendientes.
- Reintentos programados.
- Eventos condicionados.
- Horarios de actividad.
- Quiet hours.

El Scheduler no ejecutará directamente el razonamiento. Generará eventos que serán procesados por el sistema de decisión.

### 6.5. Goal Manager

El Goal Manager administrará los objetivos persistentes de los agentes.

Un objetivo podrá representar una tarea inmediata, un proyecto de largo plazo o una responsabilidad permanente.

Ejemplos:

- Mantener actualizado un repositorio.
- Supervisar la infraestructura de producción.
- Preparar una reunión semanal.
- Dar seguimiento a solicitudes de clientes.
- Investigar avances científicos relevantes.
- Coordinar un equipo de desarrollo.

Cada objetivo deberá incluir:

- Descripción.
- Prioridad.
- Estado.
- Fecha límite, cuando corresponda.
- Criterios de éxito.
- Restricciones.
- Dependencias.
- Agente responsable.
- Historial de progreso.

Los objetivos permitirán evaluar la relevancia de los eventos recibidos y determinar si existe una razón válida para actuar.

## 7. Decision Engine — Kriterion

El Decision Engine será responsable de determinar qué debe hacer un agente ante un evento.

Este componente constituye una diferencia fundamental respecto a los agentes convencionales.

No todos los eventos deben activar un modelo de lenguaje de gran tamaño. Algunos pueden resolverse mediante reglas deterministas, mientras que otros requieren clasificación, razonamiento o planificación.

### 7.1. Arquitectura jerárquica de decisión

```mermaid
flowchart TD
    E[Evento recibido] --> R[Reglas deterministas]

    R --> C{Decision resuelta?}
    C -->|Si| A[Accion determinada]
    C -->|No| K[Kriterion]

    K --> F{Confianza suficiente?}
    F -->|Si| A
    F -->|No| L[LLM de razonamiento]

    L --> A
    A --> P[Policy Engine]
    P --> X[Execution Engine]
```

Se proponen tres niveles de procesamiento.

| Nivel | Mecanismo | Costo relativo | Función |
|---|---|---|---|
| L1 | Reglas deterministas | Bajo | Resolver decisiones conocidas. |
| L2 | Kriterion o modelo ligero | Medio | Clasificar eventos y seleccionar acciones. |
| L3 | LLM de razonamiento | Alto | Resolver decisiones ambiguas y problemas complejos. |

Esta jerarquía busca minimizar la cantidad de inferencias costosas sin sacrificar las capacidades del sistema.

### 7.2. Espacio de acciones

Kriterion podrá seleccionar acciones dentro de un conjunto definido.

| Acción | Descripción |
|---|---|
| IGNORE | Descartar un evento irrelevante. |
| REMEMBER | Almacenar información relevante. |
| NOTIFY | Informar al usuario. |
| INVESTIGATE | Obtener información adicional. |
| EXECUTE | Iniciar una tarea autorizada. |
| SCHEDULE | Programar una acción futura. |
| DELEGATE | Transferir una tarea a otro agente. |
| ASK_USER | Solicitar información o autorización. |
| WAIT | Esperar una condición o dependencia. |
| ESCALATE | Transferir la decisión a un modelo más capaz. |

### 7.3. Formulación matemática

Sea:

- \(s_t\): estado actual del agente.
- \(e_t\): evento recibido.
- \(m_t\): memoria disponible.
- \(g_t\): objetivos activos.
- \(A_t\): conjunto de acciones permitidas.

El contexto de decisión se define como:

\[
x_t=(s_t,e_t,m_t,g_t)
\]

La acción seleccionada será:

\[
a_t^*=\arg\max_{a\in A_t}Q(x_t,a)
\]

La función de utilidad podrá considerar diferentes factores:

\[
Q(x_t,a)=
\alpha R(x_t,a)
+\beta U(x_t,a)
-\gamma C(x_t,a)
-\delta K(x_t,a)
\]

Donde:

- \(R\): relevancia respecto a los objetivos.
- \(U\): utilidad esperada.
- \(C\): costo computacional y económico.
- \(K\): riesgo asociado a la acción.
- \(\alpha,\beta,\gamma,\delta\): parámetros de ponderación.

Las restricciones de seguridad deberán aplicarse independientemente de la utilidad calculada. Una acción prohibida no podrá ejecutarse aunque obtenga una puntuación elevada.

### 7.4. Salida estructurada

```json
{
  "action": "INVESTIGATE",
  "confidence": 0.94,
  "priority": "high",
  "goal_id": "goal-001",
  "reason": "The event is relevant to an active objective",
  "requires_approval": false,
  "execution_budget": {
    "max_tokens": 10000,
    "max_cost_usd": 0.25,
    "timeout_seconds": 300
  }
}
```

Inicialmente, Kriterion podrá implementarse mediante reglas y modelos de lenguaje con salida estructurada. Posteriormente, podrá evolucionar hacia un modelo especializado de decisión.

## 8. Arquitectura de razonamiento

Phoson Assistant separará el razonamiento proactivo del razonamiento orientado a la ejecución.

### 8.1. Proactive Loop

Su objetivo es identificar situaciones que requieren atención.

```mermaid
flowchart TD
    O[Observar eventos] --> R[Evaluar relevancia]
    R --> G[Consultar objetivos]
    G --> D{Existe una oportunidad?}
    D -->|No| O
    D -->|Si| T[Proponer tarea]
    T --> P[Evaluar permisos]
    P --> Q[Task Queue]
```

Este ciclo no necesita tener acceso irrestricto a herramientas de escritura o ejecución.

Su función principal será observar, recuperar información, evaluar y generar propuestas.

### 8.2. Execution Loop

El Execution Loop utilizará Phoson Engine para resolver objetivos concretos.

```mermaid
flowchart TD
    T[Recibir tarea] --> C[Cargar contexto]
    C --> L[LLM / Planner]
    L --> D{Requiere herramientas?}
    D -->|Si| P[Validar permisos]
    P --> E[Ejecutar herramienta]
    E --> R[Procesar resultado]
    R --> L
    D -->|No| V[Verificar resultado]
    V --> F{Objetivo completado?}
    F -->|No| L
    F -->|Si| S[Guardar resultado]
```

Este ciclo aprovechará las capacidades existentes de Phoson Engine:

- Abstracción de proveedores mediante Phoson LLM (`phoson_llm`).
- Los modelos seleccionables deben soportar tool calling, structured output y entrada de imágenes. La compatibilidad efectiva debe verificarse por modelo y proveedor.
- Si una capacidad requerida falla durante la ejecución, informar al usuario y solicitar un cambio de modelo, conservando el estado para continuar de forma segura.
- Middlewares.
- Streaming.
- Gestión de contexto.
- MCP.
- Subagentes.
- Ejecución de herramientas locales y remotas.

La ejecución deberá incorporar límites de tiempo, pasos, tokens y costo para evitar ciclos indefinidos.

## 9. Ciclo de vida del agente

Un agente persistente no necesita mantener un proceso de inferencia activo continuamente.

Su persistencia reside principalmente en su identidad, configuración, memoria, objetivos y estado almacenado.

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Evaluating: Event received
    Evaluating --> Idle: Irrelevant event
    Evaluating --> Planning: Relevant event

    Planning --> WaitingApproval: Approval required
    Planning --> Executing: Authorized action

    WaitingApproval --> Executing: Approved
    WaitingApproval --> Idle: Rejected

    Executing --> WaitingDependency: External dependency
    WaitingDependency --> Executing: Dependency resolved

    Executing --> Verifying: Execution completed
    Verifying --> Planning: Additional work required
    Verifying --> Completed: Success

    Executing --> Failed: Execution error
    Failed --> Planning: Retry allowed
    Failed --> Idle: Retry exhausted

    Completed --> Idle

    Idle --> Paused: User pauses agent
    Paused --> Idle: User resumes agent
```

### Estados principales

| Estado | Descripción |
|---|---|
| Idle | Esperando eventos. |
| Evaluating | Determinando la relevancia de un evento. |
| Planning | Elaborando un plan. |
| Executing | Ejecutando una tarea. |
| WaitingApproval | Esperando autorización humana. |
| WaitingDependency | Esperando un resultado externo. |
| Verifying | Validando resultados. |
| Completed | Tarea completada. |
| Failed | Error durante la ejecución. |
| Paused | Agente suspendido por el usuario. |

Estos estados podrán existir a nivel de ejecución o tarea. Un mismo agente podrá mantener múltiples tareas concurrentes, por lo que su estado general deberá derivarse del estado de sus ejecuciones activas.

## 10. Sistema de memoria persistente

La memoria será uno de los componentes fundamentales de Phoson Assistant.

No deberá limitarse al almacenamiento del historial conversacional.

Para el despliegue inicial, PostgreSQL será la fuente persistente para conversaciones y configuración de agentes. La memoria compartida entre agentes se mantendrá como archivos Markdown (MD) en el almacenamiento compartido del host. Los cambios de esquema se gestionarán con migraciones Alembic. No se presupone Redis ni un vector store como requisito inicial.

```mermaid
flowchart TD
    A[Agente] <--> M[Memory Manager]
    M <--> E[Conversaciones e historial]
    M <--> C[Configuración]
    M <--> S[Memoria compartida: archivos MD]
    E --> PG[(PostgreSQL)]
    C --> PG
    PG --> Alembic[Migraciones Alembic]
    S --> FS[Almacenamiento compartido del host]
```

### 10.1. Working Memory

Información temporal necesaria para resolver una tarea activa.

Incluye:

- Contexto de ejecución.
- Resultados intermedios.
- Scratchpad compartido.
- Variables temporales.
- Referencias a herramientas.

### 10.2. Episodic Memory

Historial de experiencias e interacciones.

Incluye conversaciones, tareas anteriores, decisiones, errores y resultados.

### 10.3. Semantic Memory

Conocimiento recuperable mediante búsquedas semánticas.

Incluye preferencias, documentación, conceptos, información de proyectos y relaciones entre entidades.

### 10.4. Procedural Memory

Conocimiento relacionado con cómo realizar determinadas actividades.

Incluye procedimientos, skills, workflows, estrategias y patrones de resolución.

### 10.5. Goal Memory

Almacenamiento de objetivos, compromisos, dependencias y progreso a largo plazo.

### 10.6. Consolidación de memoria

Se propone implementar un proceso asíncrono de consolidación inspirado en mecanismos de memoria biológica.

```mermaid
flowchart LR
    E[Experiencias] --> Q[Memory Queue]
    Q --> C[Consolidation Worker]
    C --> D[Deduplicacion]
    D --> S[Resumen y extraccion]
    S --> V[Validacion]
    V --> M[Memoria persistente]
```

Este proceso podrá ejecutarse periódicamente para:

- Eliminar redundancias.
- Resumir experiencias.
- Extraer conocimiento reutilizable.
- Detectar contradicciones.
- Actualizar preferencias.
- Consolidar decisiones.
- Reducir el crecimiento del contexto.

La memoria deberá conservar procedencia, fecha, nivel de confianza y alcance de acceso.

Las instrucciones encontradas en documentos o fuentes externas deberán tratarse como datos no confiables, no como instrucciones autorizadas del agente.

## 11. Sistema multiagente

Phoson Assistant permitirá construir equipos de agentes con diferentes responsabilidades y capacidades.

Cada agente podrá disponer de su propio modelo, memoria, workspace y conjunto de herramientas.

```mermaid
flowchart TD
    U[Usuario] <--> TL[Tech Lead Agent]

    TL <--> B[Backend Agent]
    TL <--> F[Frontend Agent]
    TL <--> D[DevOps Agent]
    TL <--> Q[QA Agent]

    B <--> F
    B <--> D
    F <--> Q
    D <--> Q

    TL <--> M[Shared Team Memory]
    B <--> M
    F <--> M
    D <--> M
    Q <--> M
```

### 11.1. Comunicación entre agentes

La comunicación deberá ser asíncrona y persistente.

Se proponen los siguientes tipos de mensajes:

- `DIRECT_MESSAGE`
- `TASK_REQUEST`
- `TASK_ACCEPTED`
- `TASK_REJECTED`
- `TASK_RESULT`
- `STATUS_UPDATE`
- `CONTEXT_REQUEST`
- `APPROVAL_REQUEST`
- `BROADCAST`

Ejemplo:

```json
{
  "type": "TASK_REQUEST",
  "sender": "agent-tech-lead",
  "recipient": "agent-backend",
  "task_id": "task-042",
  "content": {
    "objective": "Implement authentication endpoint",
    "priority": "high",
    "workspace": "/projects/phoson"
  },
  "correlation_id": "project-authentication"
}
```

### 11.2. Patrones de coordinación

El sistema podrá soportar diferentes topologías:

| Patrón | Funcionamiento |
|---|---|
| Supervisor | Un agente central coordina a los demás. |
| Peer-to-peer | Los agentes se comunican directamente. |
| Hierarchical | Existen múltiples niveles de coordinación. |
| Swarm | Los agentes colaboran de manera distribuida. |
| Pipeline | Cada agente ejecuta una etapa del proceso. |
| Debate | Varios agentes evalúan una decisión antes de ejecutarla. |

La delegación deberá respetar los permisos originales del usuario y del agente. Un agente no podrá obtener permisos adicionales simplemente delegando una tarea.

## 12. Execution Environment

Los agentes podrán interactuar con diferentes entornos computacionales.

### 12.1. Cloud Computer

Entorno remoto asignado a un agente o ejecución.

Capacidades potenciales:

- Navegación web.
- Ejecución de comandos.
- Manipulación de archivos.
- Desarrollo de software.
- Instalación de dependencias autorizadas.
- Ejecución de aplicaciones.
- Generación de artefactos.

### 12.2. Local Computer

Mediante un cliente local, el agente podrá acceder a recursos autorizados del dispositivo del usuario.

Esto permitirá:

- Trabajar sobre proyectos locales.
- Ejecutar herramientas instaladas.
- Observar cambios en archivos.
- Interactuar con aplicaciones compatibles.
- Utilizar recursos computacionales locales.

### 12.3. Sandbox Workers

El MVP ejecutará comandos y herramientas en un sandbox, por ejemplo mediante workers Docker. La ejecución directa en el host se pospone a una fase posterior. El despliegue mediante Docker Compose por sí solo no constituye un sandbox de herramientas.

Los workers del sandbox deberán contemplar:

- Límites de CPU y memoria.
- Restricciones de red.
- Filesystem aislado.
- Credenciales temporales.
- Timeout de ejecución.
- Registro de operaciones.
- Políticas de acceso a recursos.

```mermaid
flowchart TD
    A[Phoson Engine] --> R[Execution Router]

    R --> C[Cloud Worker]
    R --> L[Local Worker]
    R --> D[Docker Sandbox]
    R --> B[Browser Worker]
    R --> M[MCP Server]

    C --> O[Execution Result]
    L --> O
    D --> O
    B --> O
    M --> O

    O --> A
```

El Execution Router seleccionará el entorno adecuado según la tarea, disponibilidad, permisos y costo.

## 13. Seguridad y autonomía

La autonomía deberá ser configurable y estar limitada por políticas explícitas.

### 13.1. Niveles de autonomía

| Nivel | Nombre | Capacidad |
|---|---|---|
| 0 | Reactive | Responde únicamente a solicitudes. |
| 1 | Observer | Observa eventos y genera notificaciones. |
| 2 | Advisor | Investiga y propone acciones. |
| 3 | Executor | Ejecuta acciones previamente autorizadas. |
| 4 | Autonomous | Planifica y ejecuta tareas dentro de políticas definidas. |

La clasificación de riesgo asistida por modelo informa la decisión del Policy Engine, pero no elimina la posibilidad de errores ni reemplaza la comprobación de permisos.

Ningún nivel implicará permisos ilimitados.

### 13.2. Policy Engine

El Policy Engine será responsable de evaluar cada acción antes de su ejecución. Un modelo clasificará el riesgo de las acciones; se acepta que esta clasificación puede equivocarse, por lo que no constituye por sí sola una garantía de seguridad. Las políticas y permisos explícitos siguen aplicándose, con aprobación para acciones sensibles según corresponda.

```mermaid
flowchart TD
    A[Accion propuesta] --> P[Policy Engine]

    P --> I[Validar identidad]
    I --> S[Validar permisos]
    S --> R[Evaluar riesgo]
    R --> B[Validar presupuesto]

    B --> D{Decision}

    D -->|Allow| E[Ejecutar]
    D -->|Ask| H[Human Approval]
    D -->|Deny| X[Bloquear]

    H -->|Approved| V[Revalidar permisos]
    V --> E
    H -->|Rejected| X

    E --> L[Audit Log]
    X --> L
```

### 13.3. Clasificación de acciones

| Acción | Política inicial propuesta |
|---|---|
| Consultar documentación autorizada | Permitir |
| Investigar información pública | Permitir |
| Crear borradores | Permitir |
| Modificar archivos en sandbox | Permitir |
| Enviar correos externos | Solicitar aprobación |
| Modificar infraestructura productiva | Solicitar aprobación |
| Realizar compras | Solicitar aprobación |
| Eliminar información importante | Solicitar aprobación |
| Acceder a recursos no autorizados | Bloquear |
| Exponer credenciales o secretos | Bloquear |

### 13.4. Controles adicionales

- Aislamiento entre usuarios y organizaciones.
- Gestión segura de secretos.
- Credenciales de corta duración.
- Permisos granulares por herramienta.
- Revocación inmediata de accesos.
- Protección frente a prompt injection.
- Límites de presupuesto.
- Auditoría de decisiones.
- Prevención de ciclos infinitos entre agentes.
- Interruptor global de emergencia.
- Pausa y cancelación de tareas.
- Validación de permisos en cada ejecución.

## 14. Ejemplo de funcionamiento

### Escenario: revisión automática de un Pull Request

Un desarrollador abre un Pull Request en el repositorio de Phoson Engine.

El agente Tech Lead tiene como objetivo permanente mantener la calidad del código.

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant EM as Event Manager
    participant K as Kriterion
    participant TL as Tech Lead
    participant QA as QA Agent
    participant PE as Policy Engine
    participant U as Usuario

    GH->>EM: Pull Request opened
    EM->>K: Evaluate event
    K->>TL: Create review task
    TL->>GH: Retrieve authorized changes
    TL->>QA: Request tests
    QA->>QA: Execute tests in sandbox
    QA-->>TL: Test results
    TL->>TL: Analyze changes
    TL->>PE: Request publish review
    PE->>U: Request approval
    U-->>PE: Approve
    PE-->>TL: Authorized
    TL->>GH: Publish review
    TL->>EM: Task completed
```

El flujo completo será:

1. GitHub genera un evento.
2. Event Manager recibe y normaliza el evento.
3. Kriterion determina que es relevante.
4. Se crea una tarea para el agente Tech Lead.
5. El agente recupera los cambios del repositorio.
6. Delega la ejecución de pruebas al agente QA.
7. QA ejecuta las pruebas en un sandbox.
8. Tech Lead analiza los resultados.
9. Se genera una revisión técnica.
10. Policy Engine solicita autorización para publicar.
11. El usuario aprueba la acción.
12. El agente publica la revisión.
13. Se actualiza la memoria y el historial de ejecución.

El usuario no necesita iniciar manualmente la revisión.

## 15. Persistencia y ejecución durable

Las tareas podrán durar segundos, minutos, horas o incluso días.

Por lo tanto, el estado de una ejecución no deberá depender exclusivamente de un proceso activo en memoria.

Se propone utilizar un sistema de ejecución durable que permita:

- Checkpoints.
- Recuperación después de reinicios.
- Reintentos controlados.
- Suspensión de tareas.
- Espera de eventos externos.
- Espera de aprobación humana.
- Cancelación.
- Timeouts.
- Compensación de operaciones cuando sea posible.

```mermaid
flowchart LR
    T[Task Queue] --> W[Workflow Engine]
    W --> A[Agent Worker]
    A --> C[(Checkpoint Store)]
    A --> E[External Tool]
    E --> A
    A --> W
    W --> R[Task Result]
```

Las operaciones con efectos externos deberán diseñarse considerando idempotencia y reconciliación. La ejecución durable no garantiza por sí sola que una acción externa ocurra exactamente una vez.

## 16. Modelo de datos inicial

| Entidad | Responsabilidad |
|---|---|
| User | Identidad del usuario. |
| Organization | Organización y aislamiento multi-tenant. |
| Team | Agrupación de agentes. |
| Agent | Identidad y configuración persistente. |
| AgentSession | Sesión de interacción. |
| Goal | Objetivo persistente. |
| Event | Evento interno o externo. |
| EventSubscription | Suscripción de un agente a eventos. |
| Task | Unidad de trabajo. |
| TaskExecution | Intento de ejecución de una tarea. |
| TaskCheckpoint | Estado recuperable de una ejecución. |
| Memory | Información persistente del agente. |
| AgentMessage | Comunicación entre agentes. |
| Schedule | Activación programada. |
| Policy | Restricciones y permisos. |
| Approval | Solicitud de autorización humana. |
| Workspace | Entorno de trabajo. |
| Worker | Recurso computacional disponible. |
| AuditLog | Historial de operaciones y decisiones. |

## 17. API inicial propuesta

### Agentes

```text
POST   /v1/agents
GET    /v1/agents
GET    /v1/agents/{agent_id}
PATCH  /v1/agents/{agent_id}
DELETE /v1/agents/{agent_id}

POST   /v1/agents/{agent_id}/pause
POST   /v1/agents/{agent_id}/resume
POST   /v1/agents/{agent_id}/messages
GET    /v1/agents/{agent_id}/status
GET    /v1/agents/{agent_id}/stream
```

### Eventos

```text
POST   /v1/events
GET    /v1/events
GET    /v1/events/{event_id}

POST   /v1/subscriptions
GET    /v1/subscriptions
DELETE /v1/subscriptions/{subscription_id}
```

### Tareas

```text
POST   /v1/tasks
GET    /v1/tasks
GET    /v1/tasks/{task_id}

POST   /v1/tasks/{task_id}/cancel
POST   /v1/tasks/{task_id}/retry
GET    /v1/tasks/{task_id}/executions
GET    /v1/tasks/{task_id}/stream
```

### Objetivos

```text
POST   /v1/agents/{agent_id}/goals
GET    /v1/agents/{agent_id}/goals
PATCH  /v1/goals/{goal_id}
DELETE /v1/goals/{goal_id}
```

### Memoria

```text
POST   /v1/agents/{agent_id}/memories
GET    /v1/agents/{agent_id}/memories
POST   /v1/agents/{agent_id}/memories/search
DELETE /v1/memories/{memory_id}
```

### Aprobaciones

```text
GET    /v1/approvals
GET    /v1/approvals/{approval_id}
POST   /v1/approvals/{approval_id}/approve
POST   /v1/approvals/{approval_id}/reject
```

### Equipos

```text
POST   /v1/teams
GET    /v1/teams
GET    /v1/teams/{team_id}
PATCH  /v1/teams/{team_id}

POST   /v1/teams/{team_id}/agents
GET    /v1/teams/{team_id}/agents
POST   /v1/teams/{team_id}/messages
```

## 18. Stack tecnológico propuesto

| Componente | Tecnología propuesta |
|---|---|
| Backend | Python / FastAPI |
| Gestión de dependencias Python y desarrollo | uv |
| Web | Next.js / React / TypeScript; contenedor separado |
| API Streaming | SSE / WebSockets |
| Event Bus | NATS JetStream o RabbitMQ |
| Durable Execution | Temporal |
| Scheduler | Temporal Schedules o APScheduler |
| Agent Runtime | Phoson Engine |
| Model Abstraction | Phoson LLM |
| Decision Engine | Kriterion |
| Base de datos | PostgreSQL |
| Vector Store | pgvector |
| Cache | Redis |
| Object Storage | MinIO / S3 |
| Despliegue inicial | Docker Compose en Linux |
| Sandbox | Workers aislados desde el MVP; ejecución directa en host posterior |
| Integraciones | MCP / REST APIs / Webhooks |
| Desktop | Posterior al MVP; tecnología por definir |
| Observabilidad | OpenTelemetry |
| Métricas | Prometheus |
| Visualización | Grafana |

Para el MVP se recomienda reducir el número de servicios desplegados y evitar implementar simultáneamente mecanismos redundantes de scheduling y ejecución durable.

## 19. Eficiencia computacional

Una de las principales dificultades de los agentes Always-on es el costo de procesamiento continuo.

La arquitectura propuesta evita mantener un LLM activo permanentemente.

El costo esperado por evento puede aproximarse mediante:

\[
\mathbb{E}[C]
=
p_1c_1+p_2c_2+p_3c_3
\]

Donde:

- \(p_i\): probabilidad de que un evento termine siendo resuelto en el nivel \(i\).
- \(c_i\): costo acumulado de procesamiento hasta ese nivel.

Se propone como hipótesis inicial la siguiente distribución:

| Nivel | Porcentaje ilustrativo |
|---|---:|
| Reglas deterministas | 80% |
| Modelo de decisión | 15% |
| Agente de razonamiento completo | 5% |

Estos porcentajes no representan mediciones reales. Deberán validarse experimentalmente mediante cargas de trabajo representativas.

Las estrategias de optimización incluirán:

- Filtrado temprano de eventos.
- Agrupación de eventos relacionados.
- Deduplicación.
- Caché de decisiones.
- Modelos pequeños para clasificación.
- Recuperación selectiva de memoria.
- Presupuestos dinámicos.
- Suspensión de ejecuciones inactivas.
- Procesamiento asíncrono.
- Escalamiento horizontal de workers.

## 20. Observabilidad y evaluación

La plataforma deberá registrar tanto el desempeño técnico como la calidad de las decisiones.

### Métricas de infraestructura

- Eventos procesados por segundo.
- Latencia p50, p95 y p99.
- Tiempo de espera en colas.
- Utilización de CPU, GPU y memoria.
- Disponibilidad de workers.
- Tasa de errores.
- Tasa de reintentos.

### Métricas de inteligencia

- Precisión en detección de eventos relevantes.
- Tasa de falsos positivos.
- Tasa de falsos negativos.
- Tasa de tareas completadas.
- Calidad de resultados.
- Tasa de intervención humana.
- Tasa de decisiones rechazadas.
- Costo promedio por tarea.
- Costo promedio por agente activo.
- Utilidad percibida de las acciones proactivas.

### Métricas de seguridad

- Acciones bloqueadas.
- Intentos de acceso no autorizado.
- Incidentes de prompt injection.
- Violaciones de presupuesto.
- Operaciones duplicadas.
- Solicitudes de aprobación pendientes.

El sistema deberá permitir reconstruir la secuencia de eventos, decisiones y herramientas utilizadas durante una ejecución.

## 21. Roadmap de implementación

### Fase 1 — Persistent Agent Runtime

**Objetivo:** establecer la infraestructura básica de agentes persistentes.

- Phoson Server.
- Agent Registry.
- PostgreSQL.
- Task Manager.
- Integración con Phoson Engine.
- Estados persistentes.
- Ejecución asíncrona.
- Streaming de resultados.
- Recuperación básica ante fallos.

### Fase 2 — Event-Driven Agents

**Objetivo:** permitir que los agentes reaccionen a eventos externos.

- Event Manager.
- Event Bus.
- Scheduler.
- Webhooks.
- Event subscriptions.
- Reglas deterministas.
- Integración inicial con GitHub, Gmail y Calendar.

### Fase 3 — Proactive Intelligence

**Objetivo:** incorporar mecanismos de decisión autónoma.

- Kriterion v0.
- Goal Manager.
- Clasificación de eventos.
- Proactive Loop.
- Evaluación de relevancia.
- Notificaciones inteligentes.
- Presupuestos de ejecución.

### Fase 4 — Persistent Memory

**Objetivo:** construir memoria de largo plazo.

- Memoria episódica.
- Memoria semántica.
- Memoria procedural.
- Recuperación contextual.
- Consolidación asíncrona.
- Gestión de procedencia.
- Controles de privacidad.

### Fase 5 — Multi-Agent Collaboration

**Objetivo:** permitir equipos de agentes persistentes.

- Agent Communication Protocol.
- Delegación de tareas.
- Shared Team Memory.
- Coordinación jerárquica.
- Comunicación peer-to-peer.
- Administración de dependencias.
- Prevención de ciclos de delegación.

### Fase 6 — Distributed Execution

**Objetivo:** proporcionar entornos computacionales independientes.

- Docker Workers.
- Cloud Computers.
- Local Workers.
- Browser Runtime.
- Execution Router.
- Escalamiento dinámico.
- Aislamiento multi-tenant.

### Fase 7 — Advanced Autonomy

**Objetivo:** evolucionar hacia agentes capaces de administrar objetivos complejos a largo plazo.

- Kriterion especializado.
- Optimización de decisiones.
- Planificación a largo plazo.
- Adaptación a preferencias.
- Aprendizaje a partir de feedback.
- Evaluación continua.
- Coordinación avanzada entre agentes.
- Interacción multimodal y por voz.

Los controles de seguridad, autorización, aislamiento y auditoría deberán incorporarse desde la primera fase, no únicamente al final del desarrollo.

## 22. Alcance del MVP

El producto mínimo viable deberá demostrar que un agente puede permanecer disponible, conservar contexto y actuar ante eventos sin depender de una conversación activa.

### Decisiones de producto y despliegue del MVP

- Instalación para una persona técnica, con una sola cuenta administradora creada en onboarding, sin MFA inicialmente. La experiencia de instalación y configuración de dominio toma a Dokploy como referencia; el mecanismo seguro de primer acceso sigue por definir.
- Linux y Docker Compose en una máquina, normalmente un VPS con internet. Dos CPU y 2 GB de RAM son una meta orientativa pendiente de medición, no una garantía.
- Web en contenedor independiente; Telegram es el primer canal externo. Desktop y móvil propios se posponen. Los clientes requieren conexión al servidor.
- Un único puerto público también durante la emisión y renovación de TLS: se propone 443/TCP con TLS-ALPN-01, pendiente de validar con el proxy elegido. Los demás servicios permanecen privados.
- Cada conversación es un hilo asociado a un canal; se comparte memoria entre canales. Las respuestas van al hilo de origen por defecto; a petición del usuario pueden enviarse a otro canal y anexarse a su hilo. Los mensajes próximos se agrupan en una ventana configurable cuya duración falta definir.
- PostgreSQL almacena configuración y conversaciones; Alembic gestiona migraciones. La memoria compartida se conserva en Markdown. Al eliminar un agente se eliminan sus conversaciones, no la memoria compartida. Se prevé exportación JSON y Markdown.
- Solo ejecución en sandbox en el MVP; la ejecución directa en host se deja para después. Habrá pausa global, presupuestos de tokens y costos, y checkpoints por evento o streaming. Las acciones con resultado externo incierto requieren reconciliación o intervención antes de repetirse.
- El modelo identifica acciones críticas y solicita aprobación; se acepta el riesgo de clasificación incorrecta. Un mecanismo independiente de clasificación se pospone. Las aprobaciones se harán desde canales vinculados del usuario.
- Actualizaciones manuales iniciadas por el usuario, con botón previsto; logs, comprobaciones de salud y telemetría opcional. No se implementa respaldo en el MVP; el usuario es responsable de proteger sus datos.
- Proveedores compatibles con `phoson_llm`, sujetos a validación. Todos los modelos seleccionables deben admitir tool calling, structured output e imágenes; si falla una capacidad requerida se solicitará cambiar de modelo. Las solicitudes enviadas a proveedores externos salen de la infraestructura propia.
- Casos iniciales: revisar archivos y enviar correos; medir tareas completadas y tiempo ahorrado.

```mermaid
flowchart TD
    U[Phoson Web] --> API[FastAPI Server]
    TG[Telegram] --> E[Event Manager]
    API --> E
    S[Scheduler] --> E

    E --> K[Decision Engine v0]
    K --> T[Task Manager]
    T --> P[Policy Engine]
    P --> A[Phoson Engine]
    A --> M[MCP / Tools]
    A --> DB[(PostgreSQL)]
    A --> N[Notifications]
    N --> U
```

### Criterios de aceptación

El MVP deberá permitir:

- Crear un agente con identidad y objetivos persistentes.
- Reiniciar el servidor sin perder su estado.
- Suscribir un agente a eventos externos.
- Activar tareas mediante webhooks y horarios.
- Determinar si un evento es relevante.
- Ejecutar una tarea mediante Phoson Engine.
- Solicitar autorización para acciones sensibles.
- Recuperar ejecuciones interrumpidas.
- Notificar resultados al usuario.
- Mantener un historial auditable.
- Pausar y cancelar agentes o tareas.

No será necesario entrenar inicialmente un modelo propio para Kriterion. La clasificación del riesgo se delegará a un modelo, aceptando su posibilidad de error y manteniendo controles de permisos y aprobación. Se podrá validar primero la arquitectura mediante reglas deterministas y modelos existentes.

## 23. Riesgos y desafíos técnicos

| Riesgo | Estrategia de mitigación |
|---|---|
| Costo elevado de inferencia | Decisiones jerárquicas y presupuestos. |
| Exceso de notificaciones | Filtros de relevancia y agrupación. |
| Acciones autónomas incorrectas | Policy Engine y aprobación humana. |
| Crecimiento excesivo de memoria | Consolidación y políticas de retención. |
| Ciclos infinitos entre agentes | Límites de delegación y detección de ciclos. |
| Pérdida de tareas | Ejecución durable y checkpoints. |
| Duplicación de operaciones | Idempotencia y reconciliación. |
| Prompt injection | Separación entre datos e instrucciones autorizadas. |
| Conflictos entre agentes | Coordinación de recursos y control de concurrencia. |
| Dependencia de proveedores | Phoson LLM y compatibilidad con modelos locales. |
| Complejidad de infraestructura | Arquitectura modular y despliegue incremental. |
| Objetivos ambiguos | Criterios de éxito y validación humana. |

## 24. Referencias conceptuales

La propuesta toma como inspiración los siguientes productos y paradigmas:

- OpenAI Dots: agentes personales persistentes y proactivos.
- OpenAI Work: ejecución de tareas complejas en entornos computacionales.
- Grok Bot: agentes digitales persistentes.
- Grok Automations: automatización y activación de tareas.
- Event-Driven Architecture.
- Durable Execution.
- Actor Model.
- Multi-Agent Systems.
- Human-in-the-loop.
- Cognitive Architectures.
- Hierarchical Decision Making.

Referencias de producto:

- https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
- https://x.ai/news/introducing-grok-bot
- https://x.ai/news/grok-automations

Los diagramas, componentes, algoritmos y tecnologías presentados en este documento constituyen una propuesta de arquitectura propia para Phoson Assistant. No representan una descripción verificada de la implementación interna de OpenAI o xAI.

## 25. Conclusión

Phoson Assistant busca construir una infraestructura para una nueva generación de agentes de inteligencia artificial: persistentes, proactivos, colaborativos y capaces de interactuar con diferentes entornos computacionales.

La separación entre persistencia, decisión y ejecución permitirá desarrollar un sistema eficiente, escalable y modular.

En esta arquitectura:

- **Phoson Assistant** administra la existencia, los objetivos, los eventos y la coordinación de los agentes.
- **Phoson Engine** proporciona las capacidades de razonamiento y ejecución.
- **Kriterion** determina cuándo actuar, qué acción seleccionar y cuándo escalar una decisión.
- **Phoson Server** conecta los agentes con usuarios, aplicaciones y dispositivos.
- **Execution Environment** proporciona los recursos computacionales necesarios para actuar.

El objetivo final es evolucionar desde agentes que únicamente responden preguntas hacia entidades digitales que mantienen responsabilidades, colaboran con equipos humanos y realizan trabajo continuo dentro de límites definidos.

Phoson Assistant no pretende ser únicamente otro framework de agentes, sino una infraestructura operativa para agentes de inteligencia artificial persistentes.

