// kandev only installs plugins with a program. This one has nothing to do.
package main

import "github.com/kdlbs/kandev/pluginsdk"

func main() { pluginsdk.Serve(&pluginsdk.UnimplementedPlugin{}) }
