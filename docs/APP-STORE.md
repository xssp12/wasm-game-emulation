# What this means for the App Store

Read on 30 December 2026: [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), "Last Updated: October 16, 2026". This is
our reading, not legal advice, and **nobody but Apple can say whether an app will be approved.**

## Why WebAssembly

- An app from the App Store gets no memory that is writable and executable. An emulator that makes machine code itself (a JIT) does not work there.
- A `WKWebView` runs web pages in a process of the system. That process compiles WebAssembly to machine code. The app does not.
- So an app can hold this emulator as a web page in its own bundle, and the translated game still runs as compiled code.
- In Lockdown Mode the web view's compiler is off. At best WebAssembly is interpreted then, and a big game will be too slow.

## What the guidelines say about it

- **4.7** allows apps to offer software that is not embedded in the app, and names mini games, retro game console emulators and PC emulator apps among
  them. Such apps may offer to download games. The developer answers for everything that is offered, and it has to follow the law: only games that the
  user is allowed to have.
- **4.7.1 to 4.7.5** ask for a way to filter and to report content, for the App Store's payment rules, for no access of that software to the system's own
  interfaces without Apple's permission, for consent before data is shared, for an index of the software, and for age limits.
- **2.5.2** says that an app is complete in its bundle and does not download code that changes what the app does. How that goes together with 4.7 for an
  emulator is Apple's decision in each case.
- **2.5.6** says that apps which browse the web use WebKit. This emulator uses nothing else.
- **2.5.8** rejects apps that make another desktop or home screen. A page with games is a question for the review.

## What we do not know

- We know of no PC emulator in the App Store that translates x86 code to WebAssembly in the web view. There is no precedent that we could point to.
- We have not sent an app with this code to Apple.

## What an app would still need

A screen for choosing one's own games, the points of 4.7 above, storage of saved games that the system does not clear, and a server or a bundle that
sends the two headers for shared memory (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`). Inside an app
a `WKURLSchemeHandler` is the usual place for that; we have not shown it with this code.
