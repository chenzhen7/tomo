# Third-Party Notices

tomo bundles or links the third-party components listed below. This file is
shipped with the installer (`electron-builder.yml` → `extraResources`).

## Fonts

All bundled fonts are licensed under the SIL Open Font License, Version 1.1
(full text at the bottom of this file).

### ZCOOL KuaiLe (站酷快乐体)

- Used for: desktop pet speech bubbles
- Source: https://github.com/googlefonts/zcool-kuaile
- Copyright: Copyright 2018 The ZCOOL KuaiLe Project Authors
  (https://github.com/googlefonts/zcool-kuaile)

### Geist

- Used for: management and chat UI
- Source: https://github.com/vercel/geist-font
- Copyright: Copyright 2024 The Geist Project Authors
  (https://github.com/vercel/geist-font)

### LXGW WenKai Screen (霞鹜文楷屏幕阅读版)

- Used for: desktop pet chat bubbles (WenKai style)
- Source: https://github.com/lxgw/LxgwWenKai-Screen
- Copyright: Copyright 2021 The LXGW WenKai Project Authors
  (https://github.com/lxgw/LxgwWenKai-Screen)
- The npm distribution package `lxgw-wenkai-screen-webfont` also contains
  MIT-licensed build code, Copyright (c) 2022 Chawye Hsu
  (https://github.com/chawyehsu/lxgw-wenkai-webfont).

## Bundled skill

### tomo-hatch-pet

`skills/tomo-hatch-pet` is a separate component derived from the
hatch-pet workflow distributed with OpenAI Codex. It is licensed under the
Apache License, Version 2.0. See `skills/tomo-hatch-pet/LICENSE.txt`
and `NOTICE` for details.

## Runtime dependencies

Direct runtime dependencies of the application and their declared licenses.
Transitive dependencies ship their own license files inside `node_modules`.

| Package | License |
| --- | --- |
| @anthropic-ai/sdk | Apache-2.0 |
| @base-ui/react | MIT |
| @fontsource-variable/geist | OFL-1.1 |
| @fontsource/zcool-kuaile | OFL-1.1 |
| @hugeicons/core-free-icons | MIT |
| @hugeicons/react | MIT |
| @lobehub/icons | MIT |
| @tailwindcss/vite | MIT |
| better-sqlite3 | MIT |
| class-variance-authority | Apache-2.0 |
| clsx | MIT |
| country-flag-icons | MIT |
| drizzle-orm | Apache-2.0 |
| electron-updater | MIT |
| fflate | MIT |
| lxgw-wenkai-screen-webfont | MIT (wrapper) / OFL-1.1 (fonts) |
| openai | Apache-2.0 |
| react | MIT |
| react-dom | MIT |
| recharts | MIT |
| shadcn | MIT |
| sonner | MIT |
| tailwind-merge | MIT |
| tailwindcss | MIT |
| tw-animate-css | MIT |
| ws | MIT |
| zustand | MIT |

## SIL Open Font License, Version 1.1

```text
Copyright 2018 The ZCOOL KuaiLe Project Authors (https://github.com/googlefonts/zcool-kuaile)
Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font)
Copyright 2021 The LXGW WenKai Project Authors (https://github.com/lxgw/LxgwWenKai-Screen)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
