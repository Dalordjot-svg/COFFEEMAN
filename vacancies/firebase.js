import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js';
import {getAuth,setPersistence,inMemoryPersistence} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js';
import {getDatabase} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js';
const app=initializeApp({apiKey:"AIzaSyD5mwAHrvCi7mdA5r0Fp_4n99pNUEJ__hs",authDomain:"bonoid-2c468.firebaseapp.com",databaseURL:"https://bonoid-2c468-default-rtdb.firebaseio.com",projectId:"bonoid-2c468",storageBucket:"bonoid-2c468.firebasestorage.app",messagingSenderId:"639486433884",appId:"1:639486433884:web:c3d32c0ce129113c29a499",measurementId:"G-TZMFB5N2"},'COFFEEMAN_VACANCIES');
export const auth=getAuth(app), db=getDatabase(app);
export const ready=setPersistence(auth,inMemoryPersistence);
