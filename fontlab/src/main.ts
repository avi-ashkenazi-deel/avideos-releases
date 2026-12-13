import './style.css';
import { mountApp } from './ui/app';
import { registerApp } from './ui/pwa';

registerApp();
void mountApp(document.getElementById('app')!);
