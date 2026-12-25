import type { Acts } from './acts.js';
import type { Vault } from './vault.js';
import type { IncomingHttpHeaders } from 'node:http';

export type ConnectorKind = 'mcp' | 'github-webhook' | 'webhook';
/** How a server lets people in: freely, on the vendor's page, with an app of one's own, or by key. */
export type Access = 'open' | 'sign-in' | 'own-app' | 'key';
export type Category = 'mac' | 'everyday' | 'work' | 'creative' | 'developer';
/** A server found in the public directory. Nobody has checked who runs it. */
export interface FoundServer {
  url: string;
  name: string;
  description: string;
}
/** A setting a local program reads from its environment. */
export interface ProgramSetting {
  name: string;
  about: string;
  required: boolean;
  secret: boolean;
  /** What the publisher suggests. The person sees it and can change it. */
  value: string;
  choices: string[];
}
/** A published package that runs on this computer and speaks MCP over its input and output. */
export interface Program {
  registry: 'npm' | 'pypi';
  package: string;
  version: string;
  args: string[];
  repository: string;
  settings: ProgramSetting[];
}
export interface FoundProgram extends Program {
  /** Names what the runtime itself found. Installing sends only this and the settings. */
  offer: string;
  name: string;
  description: string;
  command: string;
  /** Set when this computer lacks the tool that would run it. */
  missing?: { runner: string; url: string };
}
export type AppleApp = 'mail' | 'calendar' | 'reminders' | 'notes' | 'contacts';
export type JsonObject = Record<string, unknown>;

/** How to get a key or register an app, shown next to the field that asks for it. */
export interface ConnectorGuide {
  label: string;
  placeholder: string;
  steps: readonly string[];
}
export const connectorIcons = [
  'calendar',
  'mail',
  'note',
  'tasks',
  'user',
  'learn',
  'github',
  'jira',
  'linear',
] as const;
export type ConnectorIcon = (typeof connectorIcons)[number];
interface Look {
  /** The service's logo: the d of one SVG path drawn on a 24 by 24 grid, in one colour. */
  logo?: string;
  /** One of Maxelle's own icons, for a service whose logo may not be used. */
  icon?: ConnectorIcon;
}
/** The path ends up in markup, so nothing but path commands and numbers gets through. */
export const isLogo = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 12_000 &&
  /^[Mm][MmZzLlHhVvCcSsQqTtAae\d\s,.+-]+$/.test(value);
export const isConnectorIcon = (value: unknown): value is ConnectorIcon =>
  connectorIcons.some((icon) => icon === value);

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isConnectorKind(value: unknown): value is ConnectorKind {
  return value === 'mcp' || value === 'github-webhook' || value === 'webhook';
}

export interface ConnectorCatalogEntry extends Look {
  id: string;
  name: string;
  kind: ConnectorKind;
  url: string;
  description: string;
  requiresToken: boolean;
  tokenHelp?: string;
  guide?: ConnectorGuide;
  access: Access;
  category: Category;
  acts?: ActKind[];
}

export interface EventDetails {
  type: string;
  summary: string;
  action: string;
  repository: string;
}

export interface InboxEvent extends EventDetails {
  id: string;
  sourceId: string;
  deliveryId: string;
  receivedAt: string;
}

interface ManifestMetadata extends Look {
  id: string;
  name: string;
  description?: string;
  requiresToken?: boolean;
}

export interface McpDefinition extends ManifestMetadata {
  kind: 'mcp';
  url: string;
  readOnlyTools: Iterable<string>;
  headers?: Readonly<Record<string, string>>;
  tokenHelp?: string;
  guide?: ConnectorGuide;
  /** A token shaped like email:api_token is sent as Basic auth. */
  basicAuth?: boolean;
  access?: Access;
  category?: Category;
  /** An app on this Mac, read by a script. It has no address. */
  app?: AppleApp;
  /** Answered by the runtime itself, over the service's web API. */
  builtin?: true;
  /** What to ask for when signing in. */
  scope?: string;
  /** What a person can approve here. Each becomes one call that agents cannot make by themselves. */
  acts?: Acts;
  /** False keeps this service to reading. Otherwise agents may prepare changes for a click. */
  changes?: false;
  /** Accept any tool the server marks readOnlyHint true, as for a custom server. */
  readOnlyHinted?: boolean;
}

export interface WebhookInput {
  raw: Buffer;
  headers: IncomingHttpHeaders;
  signingSecret: string;
}

export interface WebhookDelivery {
  deliveryId: string;
  details: Pick<EventDetails, 'type' | 'summary'> &
    Partial<Pick<EventDetails, 'action' | 'repository'>>;
}

export interface WebhookDefinition extends ManifestMetadata {
  kind: 'github-webhook' | 'webhook';
  verifyAndNormalize(input: WebhookInput): WebhookDelivery | Promise<WebhookDelivery>;
}
export type ConnectorDefinition = McpDefinition | WebhookDefinition;
export type McpManifest = Omit<McpDefinition, 'readOnlyTools'> & {
  readOnlyTools: ReadonlySet<string>;
};
export type ConnectorManifest = McpManifest | (WebhookDefinition & { url: '' });

export interface ConnectorRegistry {
  get(id: string): ConnectorManifest | undefined;
  catalog: ConnectorCatalogEntry[];
}

export interface IntegrationRecord {
  id: string;
  name: string;
  kind: ConnectorKind;
  provider: string;
  url: string;
  nonce: string;
}
export interface InstalledIntegration extends Omit<IntegrationRecord, 'nonce'> {
  /** Only for a program on this computer: what runs, and where it comes from. */
  command?: string;
  repository?: string;
  hasToken: boolean;
  webhookPath: string | null;
  /** Whether Maxelle in the cloud may use it. Missing where that cannot be chosen. */
  cloud?: 'on' | 'off' | 'closed';
  /** Where other services reach this webhook, when the person is signed in to Maxelle. */
  webhookUrl?: string;
}
export interface InstallResult {
  integration: InstalledIntegration;
  webhookSecret?: string;
}

export interface ReadTool {
  name: string;
  description: string;
  inputSchema?: JsonObject;
  readOnly: true;
}
/** A tool that changes something. Agents may fill it in, and only a person's click runs it. */
export interface ChangeTool extends Omit<ReadTool, 'readOnly'> {
  title: string;
  readOnly: false;
  /** It may remove or overwrite something for good. */
  risky: boolean;
}

export type ActKind = 'mail-draft' | 'mail-send' | 'event';

export interface ConnectorTools {
  id: string;
  name: string;
  provider: string;
  tools: ReadTool[];
  changes?: ChangeTool[];
  error?: string;
}
export interface ConnectorSource {
  id: string;
  name: string;
  provider: string;
  about: string;
}
export interface ConnectorGateway {
  /** What is connected, without asking any of the services. */
  sources(): ConnectorSource[];
  tools(id: string): Promise<ConnectorTools>;
  call(id: string, name: string, args: JsonObject): Promise<JsonObject>;
}

export interface IntegrationStore {
  readonly controlToken: string;
  get(id: string): IntegrationRecord;
  signingSecret(source: IntegrationRecord): string;
  install(input: JsonObject): InstallResult;
  installProgram(
    program: Program,
    name: string,
    settings: Record<string, string>,
  ): { integration: InstalledIntegration; existed: boolean };
  /** What to start for an installed program, with the settings the person entered. */
  program(id: string): { program: Program; settings: Record<string, string> };
  remove(id: string): void;
  receive(
    source: IntegrationRecord,
    deliveryId: string,
    raw: Buffer,
    details: EventDetails,
  ): boolean;
  inbox(): InboxEvent[];
  vault: Vault;
  secret(source: Pick<IntegrationRecord, 'id' | 'url'>): string | undefined;
  keepSecret(source: Pick<IntegrationRecord, 'id' | 'url'>, value: string): void;
  list(): InstalledIntegration[];
  close(): void;
}
