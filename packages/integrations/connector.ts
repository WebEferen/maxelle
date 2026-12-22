import type { McpDefinition } from './contracts.js';

type Derived = 'kind' | 'requiresToken' | 'readOnlyTools' | 'readOnlyHinted';
/** What one file in connectors/ says about a service. */
export type Connector = Omit<McpDefinition, Derived> &
  Required<Pick<McpDefinition, 'description' | 'category' | 'access'>> & {
    /** Only these tools may run. Without a list, only tools the server marks as read-only. */
    readOnlyTools?: readonly string[];
  };

export const defineConnector = ({ readOnlyTools, ...connector }: Connector): McpDefinition => ({
  ...connector,
  kind: 'mcp',
  requiresToken: connector.access !== 'open',
  readOnlyTools: readOnlyTools ?? [],
  ...(readOnlyTools ? {} : { readOnlyHinted: true }),
});
