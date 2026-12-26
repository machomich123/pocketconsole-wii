[MK8_P1_AI_Hook]
moduleMatches = rpx

; Single-instruction P1 CPU AI: set 0x67(r30) = 1 (isAIControlled, same as the 11 CPU karts)
; WITHOUT 0x02191420=nop (which was Bullet Bill!) and keeping 0x66(r30)=0 (Human camera/HUD/GP).
0x021bc3e8 = li r10, 1
