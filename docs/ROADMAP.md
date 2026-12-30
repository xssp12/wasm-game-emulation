# Where this could go

Nothing here is promised. It is the order in which we would go on, and the reason.

1. **Firefox's start.** Let the page make all Workers ahead, so that no Worker has to make one. In a trial 60 of 60 first starts went through that way.
2. **Memory.** Read mapped files page by page when somebody looks at them, keep no second copy of the program's code in the kernel, and find out what the
   browser's engine holds for each compiled region.
3. **Pauses.** Compile in Workers beside the program's threads while these go on in the interpreter; prepare shaders before their first use; make the move
   of a thread into a fresh Worker shorter.
4. **Devices.** Measure on several iPhones and iPads, in Safari and inside a `WKWebView`, with the same programs and the same rows as in RESULTS.md; also
   whether translations are kept there.
5. **Memory order** as an option for programs that need the PC's rules.
6. **Windows programs** through Wine, which is itself a Linux program: that needs more of the kernel, and Direct3D.
7. **An app** around it with one's own games, and what Apple's rule 4.7 asks for.
