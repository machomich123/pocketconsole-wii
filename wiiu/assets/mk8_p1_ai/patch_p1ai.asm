[MK8_P1_AI_V81]
moduleMatches = 0x4DD74133, 0xB0B72984, 0xC9DFF862 ; Turbo_0005000e1010ec00_v81.rpx

; In-race AI activation (0x0218f990..0x0218f9d4):
;   lbz   r8, 0x66(r30)   ; isHuman
;   cmpwi r8, 0
;   bne   0x0218f9d8      ; skip setIsCPU(1) + activateAI for human
; Nopping 0x0218f998 activates MK8's native CPU AI on Player 1 ONLY in-race!
0x0218f998 = nop
