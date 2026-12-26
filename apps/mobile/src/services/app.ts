import './crypto-setup';
import { platform } from './platform';
import { createServices } from './services';

export const services = createServices(platform);
