# Nosso Bolso

App Android para controlar as contas da casa a dois.

- Telas em HTML/JS (`www/`, código em `src/`), empacotadas com Capacitor (`android/`).
- Dados no Firebase (Authentication + Firestore). Cada pessoa tem a sua "casa"; dá para convidar outra pessoa pelo e-mail.
- Os dados ficam protegidos pelas regras do Firestore; este repositório guarda só o código.

## Build
```
npm install
npx esbuild src/app.js --bundle --minify --format=iife --target=chrome90 --outfile=www/app.js
npx cap sync android
cd android && ./gradlew assembleDebug
```
