[MK8_P1_AI_V81]
moduleMatches = rpx

; Disable finish-line guard (0x021debfc: beq +0x3c) before bl 0x021c2cac (changeToCPU)
; Keeps the already-AI guard at 0x021dec04 so handoff runs cleanly once per racer.
0x021debfc = nop
