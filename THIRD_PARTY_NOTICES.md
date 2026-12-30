# Third-party notices

The Sustainable Use License applies to Pluma Health's own code and materials. Third-party
dependencies and the following bundled materials retain their respective terms.

- The NIHSS Brazilian Portuguese reading card adapts Figure 4 of the Brazilian Ministry of
  Health's 2020 _Linha de Cuidado do Acidente Vascular Cerebral (AVC) no Adulto_. The local
  files and the transcribed sentences are available under
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
  [Source and adaptation details](packages/medcalc-presentation/assets/nihss/PROVENANCE.md)
- The Android Gradle wrapper scripts and JAR are distributed under
  [Apache License 2.0](licenses/Apache-2.0.txt). The Windows script also carries the
  [React Native MIT notice](licenses/React-Native-MIT.txt).
- Android drawable icons derived from Lucide retain the
  [Lucide ISC and Feather MIT notices](licenses/Lucide.txt).
- Canvas 2D activity indicators in `packages/ui/src/primitives/oxyn/` and the native Android
  Canvas port (`OxynActivityView.kt`) are adapted from
  [oxyn](https://oxyn.space) (`lokidotdev/oxyn-frontend`) under the
  [MIT License](licenses/Oxyn-MIT.txt).
- The desktop main-process bundle inlines [Effect](https://effect.website) under the
  [MIT License](licenses/Effect-MIT.txt); the npm distribution itself is not shipped.

- Windows x64 packages include Microsoft Visual C++ Redistributable app-local DLLs from a
  licensed Visual Studio build toolchain, subject to Microsoft's redistribution terms.
  See [Redistributing Visual C++ files](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files).
  Build Windows releases on a licensed toolchain or set `PLUMA_VC_REDIST_DIR` to its
  official x64 CRT redistributable directory. The release build fails if the DLLs are missing.
