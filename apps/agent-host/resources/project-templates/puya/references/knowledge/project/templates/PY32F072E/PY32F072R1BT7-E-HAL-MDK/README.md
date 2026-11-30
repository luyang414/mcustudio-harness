# PY32F072R1BT7-E HAL / MDK-ARM

空工程来自 `chip-template-generate-v2` 的 `800f293a39d34a9c3a64c2c42c951e1285044ab8`。使用 v3 的 run、load、build 默认配置生成，目标为 LQFP64 的 `PY32F072R1BT7-E`，库为 HAL，IDE 为 MDK-ARM，SDK 为 `PY32F072E_Firmware_V1.1.2`。Core 源文件保留原许可声明和初始化逻辑。

Keil 项目和选项文件保留 v3 生成的原生结构。工程名、设备、内存、宏、include、分组和 scatter 路径来自生成计划。Flash 算法和寄存器文件引用取自同一 SDK 中 `Templates/PY32F072Exx_Templates/MDK-ARM/Project.uvprojx` 的 `PY32F072ExB` 目标。启动文件、`SystemInit` 和驱动取自生成时选中的 SDK，scatter 由 profile 中的内存布局生成。
