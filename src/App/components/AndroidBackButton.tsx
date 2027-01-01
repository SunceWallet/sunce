import React from "react"
import { useRouter } from "~Generic/hooks/userinterface"
import { routeUp } from "../routes"

function AndroidBackButton() {
  const router = useRouter()

  React.useEffect(() => {
    const listener = (event: Event) => {
      if (event instanceof MessageEvent && event.data === "app:backbutton") {
        const dialogs = document.querySelectorAll('body > [role="presentation"]')

        if (dialogs.length > 0) {
          // Every dialog and menu closes with Escape, if it can be closed at all
          dialogs[dialogs.length - 1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        } else {
          const { pathname, search } = router.history.location
          router.history.push(routeUp(pathname, search))
        }
      }
    }

    window.addEventListener("message", listener, false)
    const unsubscribe = () => window.removeEventListener("message", listener)
    return unsubscribe
  })

  return null
}

export default AndroidBackButton
