// iOS app: the desktop UI plus phone layout. Swift answers the same bridge commands as the Rust shell.
import '../../web/web.css';
import { store } from '../../desktop/main';
import { startAutofill } from './autofill';

startAutofill(store);
