// ==UserScript==
// @name        pppixiv
// @author      ppixiv, LaVileCreature
// @namespace   https://github.com/LaVileCreature/pppixiv
// @description Better Pixiv viewing | Sort by popularity without Premium | Fullscreen images | Faster searching | Bigger thumbnails | Download ugoira MKV | Ugoira seek bar | Download manga ZIP | One-click like, bookmark, follow | One-click zoom and pan
// @license     MIT
// @homepageURL https://github.com/LaVileCreature/pppixiv
// @supportURL  https://github.com/LaVileCreature/pppixiv/issues
// @downloadURL https://github.com/LaVileCreature/pppixiv/releases/latest/download/pppixiv.user.js
// @updateURL   https://github.com/LaVileCreature/pppixiv/releases/latest/download/pppixiv.meta.js
// @match       https://*.pixiv.net/*
// @run-at      document-start
// @noframes
// @grant       GM.xmlHttpRequest
// @grant       GM.setValue
// @grant       GM.getValue
// @connect     pixiv.net
// @connect     pximg.net
// @connect     self
//
// @comment     Note: this doesn't actually give the script access everywhere.  It just lets us request
// @comment     access to new domains at runtime.  If you use a feature that needs access to another site,
// @comment     the script manager will ask for permission the first time.
// @connect     *
//
