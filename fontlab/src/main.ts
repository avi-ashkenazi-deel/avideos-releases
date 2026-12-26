import './style.css';
import { mountApp } from './ui/app';
import { initTheme } from './ui/theme';
import { registerApp } from './ui/pwa';

initTheme();
registerApp();
void mountApp(document.getElementById('app')!);
