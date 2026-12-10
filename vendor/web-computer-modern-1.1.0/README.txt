New Computer Modern 7.0.2 (10 pt text faces) for the panes' "LaTeX" font (js/pane-font.js)
=========================================================================================

Source:   npm package web-computer-modern, version 1.1.0-new-cm-7-0-2
          https://registry.npmjs.org/web-computer-modern/-/web-computer-modern-1.1.0-new-cm-7-0-2.tgz
          (dist.integrity sha512-duk8sfiCCRdInQohtku2Wcdxn+e8P6Hl7hYgwOKw0MXZFU6P9aQYUkeeO5JAk7tnen871qdP4yS6IKbhOJS7Pg==,
          checked against the downloaded tarball)
Fonts:    New Computer Modern by Antonis Tsolomitis (https://ctan.org/pkg/newcomputermodern),
          converted to WOFF2 by the package (glyphs unaltered, see MANIFEST-WebCM.txt)
Licence:  GUST Font License (LICENSE.txt), i.e. the LaTeX Project Public License 1.3c or later

The three files are byte-for-byte copies of the package's files, renamed without spaces:

  newcm-regular.woff2  <- woff2/WebCM Serif 10 Regular.woff2  195,476 bytes
       sha256 a760441705fafd40b1dcdb40e1eb29d65c7e649e9ce9d168738b924ac0916ccb
  newcm-italic.woff2   <- woff2/WebCM Serif 10 Italic.woff2   227,380 bytes
       sha256 b9cf3e2dc2b054bba752a759b54e3622cc1db45fd1aa08a90da6c9ef6d94f102
  newcm-bold.woff2     <- woff2/WebCM Serif 10 Bold.woff2     188,512 bytes
       sha256 4d3194bb90a947d86989e72a6bae1e6f6dfbc09299132618cc9f1dbed8a7bb0f

LICENSE.txt and MANIFEST-WebCM.txt are the package's own files, unchanged.
O'ahu declares the faces under its own family name ("Oahu New Computer Modern") and fetches them
only when the LaTeX font is chosen for the panes. To check a file:
  shasum -a 256 vendor/web-computer-modern-1.1.0/*.woff2
