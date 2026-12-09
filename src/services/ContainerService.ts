import {
    Injectable,
    Optional,
    AppService,
    ProcessService,
    StdoutService,
    StderrService,
    LogService,
    ContainerService as CoreService,
    WriteStreamService
} from "@wocker/core";
import {Volume} from "@wocker/helpers";
import {Duplex} from "stream";
import type Docker from "dockerode";
import type {Container, ContainerInfo} from "dockerode";
import {ModemService} from "./ModemService";
import {ImageService} from "./ImageService";


@Injectable("DOCKER_CONTAINER_SERVICE")
export class ContainerService extends CoreService {
    public constructor(
        protected readonly appService: AppService,
        protected readonly processService: ProcessService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout),
        @Optional()
        protected readonly stderrService: StderrService = new WriteStreamService(process.stderr),
        protected readonly logService: LogService,
        protected readonly modemService: ModemService,
        protected readonly imageService: ImageService
    ) {
        super();
    }

    public get docker(): Docker {
        return this.modemService.docker;
    }

    public async create(params: CoreService.CreateParams): Promise<Container> {
        const {
            name,
            labels,
            user,
            entrypoint,
            tty = true,
            image,
            restart,
            memory,
            memorySwap,
            deviceRequests,
            ulimits,
            extraHosts,
            networkMode = "bridge",
            links = [],
            env = {} as any,
            volumes = [],
            ports = [],
            cmd = [],
            aliases,
            internal = false,
            network: networkName = "workspace"
        } = params;

        if(this.appService.isVersionGTE("1.1.6")) {
            const denyVolumes = volumes.filter((v) => {
                const volume = Volume.parse(v);

                return volume.isHostPath() && !this.appService.isAllowedPath(volume.source, internal);
            });

            if(denyVolumes.length > 0) {
                throw new Error(
                    `Mount path${denyVolumes.length > 1 ? "s" : ""} not allowed:\n` +
                    denyVolumes.map((source) => `  ${source} — run "ws mount:allow ${source}" to allow it`).join("\n")
                );
            }
        }

        try {
            const network = this.docker.getNetwork(networkName);

            await network.inspect();
        }
        catch(err) {
            if((err as any).statusCode === 404) {
                await this.docker.createNetwork({
                    Name: networkName
                });
            }
        }

        await this.imageService.pull(image);

        return this.docker.createContainer({
            name,
            User: user,
            Image: image,
            Hostname: name,
            Labels: labels,
            AttachStdin: true,
            AttachStdout: true,
            AttachStderr: true,
            OpenStdin: true,
            StdinOnce: false,
            Entrypoint: entrypoint,
            Tty: tty,
            Cmd: cmd,
            Env: Object.keys(env).map((key) => {
                const value = env[key];

                return `${key}=${value}`;
            }),
            ExposedPorts: ports.reduce<any>((res, value) => {
                const [,, containerPort, type = "tcp"] = /(\d+):(\d+)(?:\/(\w+))?/.exec(value) || [];

                if(containerPort) {
                    res[`${containerPort}/${type}`] = {};
                }

                return res;
            }, {}),
            HostConfig: {
                Memory: memory,
                MemorySwap: memorySwap,
                NetworkMode: networkMode,
                ExtraHosts: extraHosts,
                ...deviceRequests ? {
                    DeviceRequests: deviceRequests.map((request) => {
                        return {
                            Driver: request.driver,
                            Count: request.deviceIds ? undefined : request.count,
                            DeviceIDs: request.deviceIds,
                            Capabilities: request.capabilities,
                            Options: request.options
                        };
                    })
                } : {},
                Ulimits: ulimits ? Object.keys(ulimits).reduce<any>((res, name) => {
                    return [
                        ...res,
                        {
                            Name: name,
                            Hard: ulimits[name].hard,
                            Soft: ulimits[name].soft
                        }
                    ];
                }, []) : [],
                ...restart ? {
                    RestartPolicy: {
                        Name: restart
                    }
                } : {},
                Binds: volumes,
                PortBindings: ports.reduce<any>((res, value) => {
                    const [, hostPort, containerPort, type = "tcp"] = /(\d+):(\d+)(?:\/(\w+))?/.exec(value) || [];

                    if(hostPort && containerPort) {
                        res[`${containerPort}/${type}`] = [
                            {HostPort: hostPort}
                        ];
                    }
                    else {
                        this.logService.warn(`Invalid port format for container "${name}": "${value}". Expected format: hostPort:containerPort[/protocol]`);
                    }

                    return res;
                }, {}),
                ConsoleSize: [
                    this.stdoutService.rows,
                    this.stdoutService.columns
                ]
            },
            NetworkingConfig: {
                EndpointsConfig: networkMode === "host" ? {} : {
                    [networkName]: {
                        Links: links,
                        Aliases: aliases || (env.VIRTUAL_HOST ? env.VIRTUAL_HOST.split(",") : undefined)
                    }
                }
            }
        });
    }

    public async get(name: string | string[]): Promise<Container | null> {
        const containers = await this.list({
            all: true,
            name
        });

        const names = Array.isArray(name) ? name : [name];

        for(const n of names) {
            const info = containers.find((c) => c.Names.includes(`/${n}`));

            if(info) {
                return this.docker.getContainer(info.Id);
            }
        }

        return null;
    }

    public async list(options: CoreService.ListParams = {}): Promise<ContainerInfo[]> {
        const {
            all,
            label,
            name
        } = options;

        const filters: any = {};

        if(label) {
            if(typeof label === "string") {
                filters.label = [label];
            }
            else if(Array.isArray(label)) {
                filters.label = label;
            }
            else {
                filters.label = Object.entries(label).map(([key, value]) => `${key}=${value}`);
            }
        }

        if(name) {
            filters.name = Array.isArray(name) ? name : [name]
        }

        return this.docker.listContainers({
            all,
            filters
        });
    }

    public async rm(name: string): Promise<void> {
        const container = await this.get(name);

        if(!container) {
            return;
        }

        const {
            State: {
                Status
            }
        } = await container.inspect();

        if(Status === "running" || Status === "restarting") {
            try {
                await container.stop();
            }
            catch(err) {
                this.logService.error("DockerService.removeContainer", (err as any).message);
            }
        }

        try {
            await container.remove();
        }
        catch(err) {
            this.logService.error("DockerService.removeContainer: ", (err as any).message);
        }
    }

    public async exec(
        nameOrContainer: string | Container,
        options: CoreService.ExecParams,
        _tty?: boolean
    ): Promise<Duplex | null> {
        const container: Container | null = typeof nameOrContainer === "string"
            ? await this.get(nameOrContainer)
            : nameOrContainer;

        if(!container) {
            return null;
        }

        const {
            cmd = [],
            tty = false,
            attach = tty,
            user
        } = Array.isArray(options) ? {cmd: options, tty: _tty} : options;

        const exec = await container.exec({
            AttachStdin: true,
            AttachStdout: true,
            AttachStderr: true,
            Tty: tty,
            User: user,
            Cmd: cmd,
            ConsoleSize: [
                this.stdoutService.rows,
                this.stdoutService.columns
            ]
        });

        const stream = await exec.start({
            hijack: true,
            stdin: tty,
            Tty: tty
        });

        if(attach) {
            if(tty) {
                const handleResize = async () => {
                    const [width, height] = this.stdoutService.getWindowSize();

                    this.logService.debug("Exec resize", {
                        width,
                        height
                    });

                    await exec.resize({
                        w: width,
                        h: height
                    });
                };

                const unsubscribe = this.appService.isVersionGTE("1.1.10")
                    ? this.processService.on("SIGWINCH", handleResize)
                    : () => {};

                try {
                    await this.modemService.attachStream(stream);
                }
                finally {
                    unsubscribe();
                }
            }
            else {
                await this.modemService.demuxStream(stream);

                if(this.appService.isVersionGTE("1.1.2")) {
                    const {
                        ExitCode
                    } = await exec.inspect();

                    if(ExitCode) {
                        this.processService.exitCode = ExitCode;
                    }
                }
            }
        }

        return stream;
    }

    public async logs(nameOrContainer: string | Container, params: CoreService.LogsParams = {}): Promise<NodeJS.ReadableStream | null> {
        const container: Container | null = typeof nameOrContainer === "string"
            ? await this.get(nameOrContainer)
            : nameOrContainer;

        if(!container) {
            return null;
        }

        const {
            signal,
            timestamps = false,
            follow = false,
            tail = 4
        } = params || {};

        if(!follow) {
            const data = await container.logs({
                abortSignal: signal,
                stdout: true,
                stderr: true,
                follow: false,
                timestamps,
                tail
            });

            this.stdoutService.write(data);

            return null;
        }

        const stream = await container.logs({
            abortSignal: signal,
            stdout: true,
            stderr: true,
            follow: true,
            timestamps,
            tail
        });

        stream.on("data", (data: Buffer) => {
            this.stdoutService.write(data);
        });

        stream.on("error", (err: Error) => {
            if(err.message === "aborted") {
                return;
            }

            this.stderrService.write(err.message);
        });

        return stream;
    }
}
