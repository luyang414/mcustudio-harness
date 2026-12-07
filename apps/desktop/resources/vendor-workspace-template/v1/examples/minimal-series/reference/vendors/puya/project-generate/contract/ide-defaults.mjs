export const IDE_DEFAULTS = {
  "MDK-ARM": {
    "root": "MDK-ARM",
    "referenceBase": "MDK-ARM",
    "projectFile": "MDK-ARM/{{project}}.uvprojx",
    "projectOptions": "MDK-ARM/{{project}}.uvoptx",
    "groups": [
      {
        "name": "Application/MDK-ARM",
        "roles": [
          "startup"
        ]
      },
      {
        "name": "Application/User/Core",
        "roles": [
          "entry",
          "peripheral-init",
          "interrupt",
          "hal-msp"
        ]
      },
      {
        "name": "Drivers/CMSIS",
        "roles": [
          "system"
        ]
      },
      {
        "name": "Drivers/{{drivergroup}}",
        "roles": [
          "driver-source"
        ]
      }
    ],
    "buildCommand": {
      "steps": [
        {
          "executable": "UV4",
          "args": [
            "-b",
            "{{project}}.uvprojx",
            "-o",
            "build.log"
          ],
          "cwd": "MDK-ARM",
          "shell": false
        }
      ]
    }
  },
  "IAR": {
    "root": "EWARM",
    "referenceBase": "EWARM",
    "projectFile": "EWARM/{{project}}.ewp",
    "projectOptions": "EWARM/{{project}}.eww",
    "groups": [
      {
        "name": "Startup",
        "roles": [
          "startup"
        ]
      },
      {
        "name": "Application",
        "roles": [
          "entry",
          "peripheral-init",
          "interrupt",
          "hal-msp"
        ]
      },
      {
        "name": "Drivers/CMSIS",
        "roles": [
          "system"
        ]
      },
      {
        "name": "Drivers/{{drivergroup}}",
        "roles": [
          "driver-source"
        ]
      }
    ],
    "buildCommand": {
      "steps": [
        {
          "executable": "IarBuild",
          "args": [
            "{{project}}.ewp",
            "-build",
            "Debug"
          ],
          "cwd": "EWARM",
          "shell": false
        }
      ]
    }
  },
  "EIDE": {
    "root": "EIDE",
    "referenceBase": "EIDE",
    "projectFile": "EIDE/{{project}}.code-workspace",
    "projectOptions": "EIDE/.eide/eide.json",
    "groups": [
      {
        "name": "Startup",
        "roles": [
          "startup"
        ]
      },
      {
        "name": "Application",
        "roles": [
          "entry",
          "peripheral-init",
          "interrupt",
          "hal-msp"
        ]
      },
      {
        "name": "Drivers/CMSIS",
        "roles": [
          "system"
        ]
      },
      {
        "name": "Drivers/{{drivergroup}}",
        "roles": [
          "driver-source"
        ]
      }
    ],
    "buildCommand": {
      "steps": [
        {
          "executable": "make",
          "args": [],
          "cwd": "EIDE",
          "shell": false
        }
      ]
    }
  },
  "Makefile": {
    "root": ".",
    "referenceBase": ".",
    "projectFile": "Makefile",
    "groups": [],
    "buildCommand": {
      "steps": [
        {
          "executable": "make",
          "args": [
            "-j"
          ],
          "cwd": ".",
          "shell": false
        }
      ]
    }
  },
  "CMake": {
    "root": ".",
    "referenceBase": ".",
    "projectFile": "CMakeLists.txt",
    "projectOptions": "CMakePresets.json",
    "groups": [],
    "buildCommand": {
      "steps": [
        {
          "executable": "cmake",
          "args": [
            "--preset",
            "default"
          ],
          "cwd": ".",
          "shell": false
        },
        {
          "executable": "cmake",
          "args": [
            "--build",
            "--preset",
            "default"
          ],
          "cwd": ".",
          "shell": false
        }
      ]
    }
  }
}
