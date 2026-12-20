/* Registra el loader ESM de QA para ejecutar pruebas de módulos de servidor con `node --test`. */
import { register } from 'node:module';

register('./qa-hybrid-loader.mjs', import.meta.url);
