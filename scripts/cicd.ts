import { providerAbstract } from "jive-abstract-connector/tools/provider-abstract.ts";
import { runResourceCli } from "jive-abstract-connector/tools/resource-cli/public/cli.ts";
import { backendHostWithDeployments } from "jive-abstract-connector-backend-host";
import { version } from "../package.json";

runResourceCli({
  abstract: providerAbstract({
    packageName: "jive-abstract-connector-backend-host",
    provider: backendHostWithDeployments,
    exportName: "backendHostWithDeployments",
    componentApiType: "BackendHostDeploymentComponentApi",
  }),
  version,
});
