# MusiShine APK (GitHub se free build)
1. github.com par free account banao, naya repository banao (name: musishine-app).
2. Is zip ke andar ki saari files/folders (www, assets, .github, package.json, capacitor.config.json, .gitignore) repository mein upload karo.
   Dhyan: `.github/workflows/build-apk.yml` file zaroor upload honi chahiye (hidden folder hai).
   Agar na jaye to GitHub par "Add file > Create new file" mein path `.github/workflows/build-apk.yml` likho aur file ka content paste karo.
3. Repository mein Actions tab kholo, "Build APK" chuno, "Run workflow" dabao.
4. 5-8 minute baad run complete hone par neeche Artifacts mein "MusiShine-apk" download karo, zip kholo, `app-debug.apk` install karo.
