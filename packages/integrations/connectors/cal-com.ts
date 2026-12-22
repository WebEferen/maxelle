import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'cal-com',
  name: 'Cal.com',
  description: 'See your bookings and availability.',
  category: 'everyday',
  access: 'sign-in',
  url: 'https://mcp.cal.com/mcp',
});
